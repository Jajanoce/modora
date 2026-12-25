/*
 * Static property probe for the opt-in A2DP compatibility tracer.
 *
 * Creates a GStreamer element through its factory, reads the current
 * "slave-method" enum and exits. It never changes element state, never
 * connects to PulseAudio/PipeWire and never plays audio.
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

#include <gst/gst.h>
#include <stdlib.h>
#include <string.h>

static gboolean
factory_uses_plugin (GstElementFactory * factory, const gchar * expected)
{
  GstPlugin *plugin = gst_plugin_feature_get_plugin (GST_PLUGIN_FEATURE (factory));
  const gchar *filename = plugin != NULL ? gst_plugin_get_filename (plugin) : NULL;
  gchar *actual_path = filename != NULL ? realpath (filename, NULL) : NULL;
  gchar *expected_path = realpath (expected, NULL);
  gboolean matches = actual_path != NULL && expected_path != NULL &&
      strcmp (actual_path, expected_path) == 0;

  if (!matches)
    g_printerr ("expected factory plugin %s, loaded %s\n", expected,
        filename != NULL ? filename : "(no plugin file)");

  free (actual_path);
  free (expected_path);
  if (plugin != NULL)
    gst_object_unref (plugin);
  return matches;
}

int
main (int argc, char **argv)
{
  const gchar *factory_name = "pulsesink";
  GstElement *element;
  GstElementFactory *factory;
  GParamSpec *pspec;
  GEnumClass *enum_class;
  GEnumValue *enum_value;
  gint slave_method = -1;

  gst_init (&argc, &argv);

  if (argc > 1)
    factory_name = argv[1];

  element = gst_element_factory_make (factory_name, "modora-a2dp-probe");
  if (element == NULL) {
    g_printerr ("factory=%s missing\n", factory_name);
    return 2;
  }

  factory = gst_element_get_factory (element);
  if (factory == NULL) {
    g_printerr ("factory=%s has no GstElementFactory\n", factory_name);
    gst_object_unref (element);
    return 2;
  }

  if (argc > 2 && !factory_uses_plugin (factory, argv[2])) {
    gst_object_unref (element);
    return 2;
  }

  pspec = g_object_class_find_property (G_OBJECT_GET_CLASS (element),
      "slave-method");
  if (pspec == NULL || !G_IS_PARAM_SPEC_ENUM (pspec)) {
    g_printerr ("factory=%s has no enum slave-method property\n",
        factory_name);
    gst_object_unref (element);
    return 2;
  }

  enum_class = G_PARAM_SPEC_ENUM (pspec)->enum_class;
  g_object_get (element, "slave-method", &slave_method, NULL);
  enum_value = g_enum_get_value (enum_class, slave_method);

  g_print ("factory=%s slave-method=%s(%d)\n",
      gst_plugin_feature_get_name (GST_PLUGIN_FEATURE (factory)),
      enum_value != NULL ? enum_value->value_nick : "unknown", slave_method);

  /* No gst_element_set_state() call: keeping the element in NULL state is
   * what makes this probe safe to run while other audio is active. */
  gst_object_unref (element);
  return 0;
}
