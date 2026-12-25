/*
 * Opt-in Linux bluez A2DP compatibility tracer for GStreamer pulsesink.
 *
 * Incident evidence (INC-AUDIO-BT-001, L7) isolated a Bluetooth-only dropout
 * to the GStreamer clocksync/pulsesink clock-slaving interaction on a PipeWire
 * A2DP route. Setting the Pulse audio sink to slave-method=none restored the
 * monitor captures. This tracer applies that setting process-locally, and only
 * when all of these explicit gates are present before the process starts:
 *
 *   1. the tracer was explicitly enabled with GST_TRACERS=modoraa2dp;
 *   2. MODORA_GST_A2DP_COMPAT=1 is set;
 *   3. MODORA_GST_A2DP_SINK, or else PULSE_SINK, names a bluez A2DP output.
 *
 * Only elements created by the pulsesink factory are touched. No global
 * configuration, plugin installation, audio playback or Core change is made.
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

#ifndef PACKAGE
#define PACKAGE "modora-a2dp-compat"
#endif

#include <gst/gst.h>
#include <gst/gsttracer.h>
#include <gst/audio/gstaudiobasesink.h>

#define MODORA_A2DP_OPT_IN_ENV "MODORA_GST_A2DP_COMPAT"
#define MODORA_A2DP_SINK_ENV "MODORA_GST_A2DP_SINK"
#define MODORA_A2DP_TRACER_NAME "modoraa2dp"
#define MODORA_A2DP_TARGET_FACTORY "pulsesink"
#define MODORA_A2DP_TARGET_PROPERTY "slave-method"

GST_DEBUG_CATEGORY_STATIC (gst_modora_a2dp_compat_debug);
#define GST_CAT_DEFAULT gst_modora_a2dp_compat_debug

typedef struct _GstModoraA2dpCompat GstModoraA2dpCompat;
typedef struct _GstModoraA2dpCompatClass GstModoraA2dpCompatClass;

struct _GstModoraA2dpCompat
{
  GstTracer parent;

  gboolean active;
};

struct _GstModoraA2dpCompatClass
{
  GstTracerClass parent_class;
};

G_DEFINE_TYPE (GstModoraA2dpCompat, gst_modora_a2dp_compat, GST_TYPE_TRACER)

#define GST_TYPE_MODORA_A2DP_COMPAT (gst_modora_a2dp_compat_get_type ())
#define GST_MODORA_A2DP_COMPAT(obj) \
  (G_TYPE_CHECK_INSTANCE_CAST ((obj), GST_TYPE_MODORA_A2DP_COMPAT, \
      GstModoraA2dpCompat))

static gboolean
opt_in_is_enabled (void)
{
  const gchar *value = g_getenv (MODORA_A2DP_OPT_IN_ENV);

  return value != NULL && g_strcmp0 (value, "1") == 0;
}

static gboolean
pulse_sink_matches_bluez_name (const gchar * pulse_sink)
{
  gchar *normalized;
  gboolean matches;

  if (pulse_sink == NULL)
    return FALSE;

  normalized = g_ascii_strdown (pulse_sink, -1);
  g_strstrip (normalized);

  /* PipeWire's bluez_output.* prefix does not identify the active profile.
   * The explicit opt-in must be used only after confirming A2DP. For
   * PulseAudio's bluez_sink.* names, require the .a2dp_sink suffix. */
  matches = g_str_has_prefix (normalized, "bluez_output.") ||
      (g_str_has_prefix (normalized, "bluez_sink.") &&
      g_str_has_suffix (normalized, ".a2dp_sink"));

  g_free (normalized);
  return matches;
}

/* "element-new" hook signature verified against GStreamer 1.28.9:
 * (GstTracer *tracer, GstClockTime ts, GstElement *element). The hook is
 * dispatched after the element and its factory exist, but before factory
 * construction properties are applied, so an explicit application setting
 * still wins. */
static void
gst_modora_a2dp_compat_element_new (GstTracer * tracer, GstClockTime ts,
    GstElement * element)
{
  GstModoraA2dpCompat *self = GST_MODORA_A2DP_COMPAT (tracer);
  GstElementFactory *factory;
  const gchar *factory_name;
  gint slave_method = -1;

  (void) ts;

  if (!self->active || element == NULL || !GST_IS_ELEMENT (element))
    return;

  factory = gst_element_get_factory (element);
  if (factory == NULL)
    return;

  factory_name = gst_plugin_feature_get_name (GST_PLUGIN_FEATURE (factory));
  if (g_strcmp0 (factory_name, MODORA_A2DP_TARGET_FACTORY) != 0)
    return;

  if (g_object_class_find_property (G_OBJECT_GET_CLASS (element),
          MODORA_A2DP_TARGET_PROPERTY) == NULL) {
    GST_WARNING_OBJECT (self,
        "%s from factory %s has no %s; leaving it unchanged",
        GST_ELEMENT_NAME (element), factory_name,
        MODORA_A2DP_TARGET_PROPERTY);
    return;
  }

  g_object_get (element, MODORA_A2DP_TARGET_PROPERTY, &slave_method, NULL);
  if (slave_method == GST_AUDIO_BASE_SINK_SLAVE_NONE) {
    GST_LOG_OBJECT (self, "%s already has %s=none",
        GST_ELEMENT_NAME (element), MODORA_A2DP_TARGET_PROPERTY);
    return;
  }

  gst_util_set_object_arg (G_OBJECT (element), MODORA_A2DP_TARGET_PROPERTY,
      "none");
  GST_INFO_OBJECT (self, "set %s %s: %d -> %d for the opted-in Bluetooth output",
      GST_ELEMENT_NAME (element), MODORA_A2DP_TARGET_PROPERTY, slave_method,
      GST_AUDIO_BASE_SINK_SLAVE_NONE);
}

static void
gst_modora_a2dp_compat_class_init (GstModoraA2dpCompatClass * klass)
{
  (void) klass;

  GST_DEBUG_CATEGORY_INIT (gst_modora_a2dp_compat_debug,
      "modora-a2dp-compat", 0,
      "Opt-in bluez A2DP pulsesink clock-slaving compatibility");
}

static void
gst_modora_a2dp_compat_init (GstModoraA2dpCompat * self)
{
  const gchar *pulse_sink = g_getenv (MODORA_A2DP_SINK_ENV);
  gboolean enabled = opt_in_is_enabled ();

  if (pulse_sink == NULL || pulse_sink[0] == '\0')
    pulse_sink = g_getenv ("PULSE_SINK");
  self->active = enabled && pulse_sink_matches_bluez_name (pulse_sink);

  if (!self->active) {
    const gchar *opt_in_status = enabled ? "enabled" :
        (g_getenv (MODORA_A2DP_OPT_IN_ENV) == NULL ? "unset" : "rejected");
    const gchar *sink_status = pulse_sink == NULL ? "unset" :
        (enabled ? "not matched" : "not checked");

    GST_INFO_OBJECT (self, "inactive (opt-in=%s, sink=%s)",
        opt_in_status, sink_status);
    return;
  }

  GST_INFO_OBJECT (self,
      "active for a matching Bluetooth sink name; pulsesink elements will use slave-method=none");
  gst_tracing_register_hook (GST_TRACER (self), "element-new",
      G_CALLBACK (gst_modora_a2dp_compat_element_new));
}

static gboolean
plugin_init (GstPlugin * plugin)
{
  return gst_tracer_register (plugin, MODORA_A2DP_TRACER_NAME,
      gst_modora_a2dp_compat_get_type ());
}

GST_PLUGIN_DEFINE (GST_VERSION_MAJOR, GST_VERSION_MINOR, modoraa2dp,
    "Opt-in bluez A2DP pulsesink compatibility tracer",
    plugin_init, "0.1.0", "AGPL-3.0-or-later", "modora-a2dp-compat",
    "local prototype")
