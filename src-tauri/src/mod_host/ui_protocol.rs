//! Read-only `modora-mod` custom protocol for v5 mod UI bundles.
//!
//! Tauri exposes a registered custom scheme as `modora-mod://localhost/<path>`
//! on Linux and macOS, and as `http://modora-mod.localhost/<path>` on
//! Windows/Android WebView2. Wry rewrites the Windows workaround form back to
//! `modora-mod://localhost/<path>` before the request reaches the Tauri
//! handler, but the pure core accepts both absolute forms so callers and tests
//! do not depend on that rewrite.
//!
//! URL path mapping: `/<mod_id>/<version>/<ui-relative-path>` maps to the
//! manifest-declared path `ui/<ui-relative-path>`. For example
//! `/fixture.ui/1.0.0/index.html` maps to `ui/index.html`, and
//! `/fixture.ui/1.0.0/assets/style.css` maps to `ui/assets/style.css`. The URL
//! path never contains a leading `ui/`. [`mod_ui_url`] accepts a manifest path
//! such as `spec.entry` and builds the platform-appropriate URL; U2 should use
//! it when setting the iframe `src`.
//!
//! The protocol is strictly read-only: only `GET` is served, the body is
//! ignored, and the handler never writes files or mutates host state. A request
//! is rejected with 400 when its URI is foreign/malformed, has a query or
//! fragment, contains unsafe path segments (`.`, `..`, empty, backslash, NUL or
//! other control characters), has an invalid percent-escape or decodes a
//! segment to `/`, `\` or NUL, has an invalid id/version, or fails
//! `normalize_ui_path`. Unknown/inactive mod or version and undeclared files
//! are 404. Resolver errors and serve-time integrity failures (missing file,
//! symlink/reparse, wrong length or digest) are 500. Every response carries
//! `Content-Type`, `X-Content-Type-Options: nosniff`, `Cache-Control: no-store`,
//! the strict CSP and `Referrer-Policy: no-referrer`; error headers use
//! `text/plain; charset=utf-8`. No filesystem paths appear in error bodies.
//!
//! The CSP names the platform URL of the requested mod version
//! (`modora-mod://localhost/<id>/<version>/`, or
//! `http://modora-mod.localhost/<id>/<version>/` on Windows) instead of
//! `'self'`. A sandboxed iframe has an opaque origin, so WebKitGTK does not
//! match `'self'` to those URLs and blocks the mod's CSS and JS. The trailing
//! slash is the path prefix that matches nested assets without matching
//! another mod. Id and version are validated before they are interpolated, and
//! a response with no validated scope carries no host source.

use super::{
    import,
    manifest::{self, UiFile, UiSpec},
    runtime::ModHostState,
};
use std::{
    io::Read,
    path::{Path, PathBuf},
};
use tauri::http::{
    header::CONTENT_TYPE,
    Request, Response, StatusCode,
};

/// Registered scheme name.
pub(crate) const SCHEME: &str = "modora-mod";

/// CSP for a response that has no validated mod scope. No `'self'` and no host
/// source, so a sandboxed document cannot load anything.
pub(crate) const CSP_UNSCOPED: &str = "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src 'none'; connect-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'";

const ERROR_CONTENT_TYPE: &str = "text/plain; charset=utf-8";

fn platform_ui_origin() -> &'static str {
    #[cfg(windows)]
    {
        "http://modora-mod.localhost"
    }
    #[cfg(not(windows))]
    {
        "modora-mod://localhost"
    }
}

/// Returns the CSP for one validated mod version, or `None` when `id` or
/// `version` is not safe to interpolate. The source is the platform URL prefix
/// `origin/<id>/<version>/`, which WebKitGTK matches for that mod's nested
/// assets and not for another mod.
pub(crate) fn content_security_policy(id: &str, version: &str) -> Option<String> {
    if !csp_source_token(id) || !csp_source_token(version) {
        return None;
    }
    if !manifest::valid_id(id) || semver::Version::parse(version).is_err() {
        return None;
    }
    let source = format!("{}{id}/{version}/", platform_ui_origin_slash());
    Some(format!(
        "default-src 'none'; script-src {source}; style-src {source} 'unsafe-inline'; img-src {source} data:; font-src {source}; connect-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'"
    ))
}

fn platform_ui_origin_slash() -> String {
    format!("{}/", platform_ui_origin())
}

/// ASCII token that cannot end a CSP directive or add another source.
/// Semver build metadata may contain `+`; ids and versions never contain
/// `;`, whitespace, quotes, or slashes.
fn csp_source_token(value: &str) -> bool {
    !value.is_empty()
        && value.bytes().all(|byte| {
            byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'+')
        })
}

fn respond(
    status: StatusCode,
    content_type: &'static str,
    body: Vec<u8>,
    csp: &str,
) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header(CONTENT_TYPE, content_type)
        .header("x-content-type-options", "nosniff")
        .header("cache-control", "no-store")
        .header("content-security-policy", csp)
        .header("referrer-policy", "no-referrer")
        .body(body)
        .expect("static protocol response")
}

fn error(status: StatusCode, message: &'static str, csp: &str) -> Response<Vec<u8>> {
    respond(status, ERROR_CONTENT_TYPE, message.as_bytes().to_vec(), csp)
}

/// Pure request core, testable without a webview.
pub(super) fn serve(
    request_uri: &str,
    method: &str,
    resolver: impl Fn(&str, &str) -> Result<Option<(PathBuf, UiSpec)>, &'static str>,
) -> Response<Vec<u8>> {
    serve_with(request_uri, method, resolver, read_declared_file)
}

fn serve_with<R>(
    request_uri: &str,
    method: &str,
    resolver: impl Fn(&str, &str) -> Result<Option<(PathBuf, UiSpec)>, &'static str>,
    read: R,
) -> Response<Vec<u8>>
where
    R: FnOnce(&Path, &str, &UiFile) -> Result<Vec<u8>, ()>,
{
    if method != "GET" {
        return error(
            StatusCode::METHOD_NOT_ALLOWED,
            "method not allowed",
            CSP_UNSCOPED,
        );
    }
    let Ok(target) = parse_request(request_uri) else {
        return error(StatusCode::BAD_REQUEST, "bad request", CSP_UNSCOPED);
    };
    let Some(csp) = content_security_policy(&target.id, &target.version) else {
        return error(StatusCode::BAD_REQUEST, "bad request", CSP_UNSCOPED);
    };
    let (root, spec) = match resolver(&target.id, &target.version) {
        Ok(Some(bundle)) => bundle,
        Ok(None) => return error(StatusCode::NOT_FOUND, "not found", &csp),
        Err(_) => return error(StatusCode::INTERNAL_SERVER_ERROR, "internal error", &csp),
    };
    let Some(declared) = spec
        .files
        .iter()
        .find(|file| file.path == target.manifest_path)
    else {
        return error(StatusCode::NOT_FOUND, "not found", &csp);
    };
    let Some(content_type) = manifest::ui_content_type(&declared.path) else {
        return error(StatusCode::INTERNAL_SERVER_ERROR, "internal error", &csp);
    };
    let Some(relative) = manifest::ui_relative(&target.manifest_path) else {
        return error(StatusCode::INTERNAL_SERVER_ERROR, "internal error", &csp);
    };
    match read(&root, relative, declared) {
        Ok(bytes) => respond(StatusCode::OK, content_type, bytes, &csp),
        Err(()) => error(StatusCode::INTERNAL_SERVER_ERROR, "internal error", &csp),
    }
}

struct RequestTarget {
    id: String,
    version: String,
    manifest_path: String,
}

fn parse_request(uri: &str) -> Result<RequestTarget, ()> {
    if uri.contains(['?', '#']) {
        return Err(());
    }
    let (scheme, rest) = uri.split_once("://").ok_or(())?;
    let (authority, path) = rest.split_once('/').ok_or(())?;
    let allowed_authority = if scheme.eq_ignore_ascii_case(SCHEME) {
        authority.eq_ignore_ascii_case("localhost")
    } else if scheme.eq_ignore_ascii_case("http") {
        authority.eq_ignore_ascii_case("modora-mod.localhost")
    } else {
        false
    };
    if !allowed_authority || path.is_empty() {
        return Err(());
    }
    let raw_segments: Vec<&str> = path.split('/').collect();
    if raw_segments.len() < 3 || raw_segments.iter().any(|segment| segment.is_empty()) {
        return Err(());
    }
    let mut decoded = Vec::with_capacity(raw_segments.len());
    for raw in raw_segments {
        let segment = percent_decode(raw).ok_or(())?;
        if segment == "."
            || segment == ".."
            || segment.is_empty()
            || segment.contains(['/', '\\', '\0'])
            || segment.chars().any(|c| c.is_control())
        {
            return Err(());
        }
        decoded.push(segment);
    }
    let mut segments = decoded.into_iter();
    let id = segments.next().ok_or(())?;
    let version = segments.next().ok_or(())?;
    if !manifest::valid_id(&id) || semver::Version::parse(&version).is_err() {
        return Err(());
    }
    let relative = segments.collect::<Vec<_>>().join("/");
    let manifest_path = format!("ui/{relative}");
    if manifest::normalize_ui_path(&manifest_path).as_deref() != Some(manifest_path.as_str()) {
        return Err(());
    }
    Ok(RequestTarget {
        id,
        version,
        manifest_path,
    })
}

fn percent_decode(segment: &str) -> Option<String> {
    let bytes = segment.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            let high = hex_nibble(*bytes.get(index + 1)?)?;
            let low = hex_nibble(*bytes.get(index + 2)?)?;
            decoded.push((high << 4) | low);
            index += 3;
        } else {
            decoded.push(bytes[index]);
            index += 1;
        }
    }
    String::from_utf8(decoded).ok()
}

fn hex_nibble(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

fn percent_encode_segment(segment: &str) -> String {
    let mut encoded = String::with_capacity(segment.len());
    for byte in segment.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'~') {
            encoded.push(byte as char);
        } else {
            encoded.push_str(&format!("%{byte:02X}"));
        }
    }
    encoded
}

/// Platform-appropriate iframe URL for a manifest-declared `ui/...` path.
#[allow(dead_code)] // U2 composes the iframe src from this helper.
pub(crate) fn mod_ui_url(id: &str, version: &str, manifest_path: &str) -> Option<String> {
    if !manifest::valid_id(id) || semver::Version::parse(version).is_err() {
        return None;
    }
    let normalized = manifest::normalize_ui_path(manifest_path)?;
    if normalized != manifest_path {
        return None;
    }
    let relative = manifest::ui_relative(&normalized)?;
    let encoded = relative
        .split('/')
        .map(percent_encode_segment)
        .collect::<Vec<_>>()
        .join("/");
    let base = platform_ui_origin();
    Some(format!("{base}/{id}/{version}/{encoded}"))
}

/// Tauri handler adapter: resolves through the live host slot lock.
pub(crate) fn handle(state: &ModHostState, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    serve(
        &request.uri().to_string(),
        request.method().as_str(),
        |id, version| state.active_ui_bundle(id, version),
    )
}

/// Response used before the host state has been managed by setup.
pub(crate) fn unavailable() -> Response<Vec<u8>> {
    error(
        StatusCode::INTERNAL_SERVER_ERROR,
        "internal error",
        CSP_UNSCOPED,
    )
}

fn read_declared_file(root: &Path, relative: &str, declared: &UiFile) -> Result<Vec<u8>, ()> {
    if declared.bytes > manifest::UI_MAX_FILE_BYTES {
        return Err(());
    }
    read_nofollow(root, relative, declared)
}

fn read_bounded(file: std::fs::File, declared: &UiFile) -> Result<Vec<u8>, ()> {
    let mut bytes = Vec::with_capacity(declared.bytes.min(64 * 1024) as usize);
    let mut handle = (&file).take(declared.bytes.saturating_add(1));
    handle.read_to_end(&mut bytes).map_err(|_| ())?;
    if bytes.len() as u64 != declared.bytes || import::sha256(&bytes) != declared.sha256 {
        return Err(());
    }
    Ok(bytes)
}

#[cfg(unix)]
fn read_nofollow(root: &Path, relative: &str, declared: &UiFile) -> Result<Vec<u8>, ()> {
    use std::os::unix::fs::OpenOptionsExt;

    let parts: Vec<&str> = relative.split('/').collect();
    let (name, parents) = parts.split_last().ok_or(())?;
    if name.is_empty()
        || parents.iter().any(|part| {
            part.is_empty() || *part == "." || *part == ".." || part.contains(['\\', '\0'])
        })
    {
        return Err(());
    }
    // root is the host-private package `ui/` directory; opening it with
    // O_NOFOLLOW and each remaining component via openat(O_NOFOLLOW) avoids
    // canonicalizing the serve path.
    let mut directory = std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
        .open(root)
        .map_err(|_| ())?;
    for part in parents {
        directory = openat_nofollow(&directory, part, libc::O_RDONLY | libc::O_DIRECTORY)?;
    }
    let file = openat_nofollow(&directory, name, libc::O_RDONLY | libc::O_NONBLOCK)?;
    if !file.metadata().map_err(|_| ())?.is_file() {
        return Err(());
    }
    read_bounded(file, declared)
}

#[cfg(unix)]
fn openat_nofollow(
    directory: &std::fs::File,
    name: &str,
    flags: libc::c_int,
) -> Result<std::fs::File, ()> {
    use std::{
        ffi::CString,
        os::fd::{AsRawFd, FromRawFd},
    };

    let name = CString::new(name).map_err(|_| ())?;
    // SAFETY: the directory descriptor is live for the call and `name` is a
    // NUL-terminated string that outlives it.
    let fd = unsafe {
        libc::openat(
            directory.as_raw_fd(),
            name.as_ptr(),
            flags | libc::O_NOFOLLOW | libc::O_CLOEXEC,
        )
    };
    if fd < 0 {
        return Err(());
    }
    // SAFETY: `openat` returned a new owned descriptor.
    Ok(unsafe { std::fs::File::from_raw_fd(fd) })
}

#[cfg(not(unix))]
fn read_nofollow(root: &Path, relative: &str, declared: &UiFile) -> Result<Vec<u8>, ()> {
    use std::fs::OpenOptions;

    let parts: Vec<&str> = relative.split('/').collect();
    let (name, parents) = parts.split_last().ok_or(())?;
    if name.is_empty()
        || parents.iter().any(|part| {
            part.is_empty() || *part == "." || *part == ".." || part.contains(['\\', '\0'])
        })
    {
        return Err(());
    }
    let mut path = root.to_path_buf();
    reject_reparse(root)?;
    if !std::fs::metadata(root).map_err(|_| ())?.is_dir() {
        return Err(());
    }
    for part in parents {
        path.push(part);
        reject_reparse(&path)?;
        if !std::fs::metadata(&path).map_err(|_| ())?.is_dir() {
            return Err(());
        }
    }
    path.push(name);
    reject_reparse(&path)?;
    if !std::fs::symlink_metadata(&path).map_err(|_| ())?.is_file() {
        return Err(());
    }
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // FILE_FLAG_OPEN_REPARSE_POINT: inspect the final entry, not its target.
        options.custom_flags(0x0020_0000);
    }
    let file = options.open(&path).map_err(|_| ())?;
    if !file.metadata().map_err(|_| ())?.is_file() {
        return Err(());
    }
    read_bounded(file, declared)
}

#[cfg(all(not(unix), windows))]
fn reject_reparse(path: &Path) -> Result<(), ()> {
    use std::os::windows::fs::MetadataExt;
    let metadata = std::fs::symlink_metadata(path).map_err(|_| ())?;
    if metadata.file_type().is_symlink() || metadata.file_attributes() & 0x400 != 0 {
        Err(())
    } else {
        Ok(())
    }
}

#[cfg(all(not(unix), not(windows)))]
fn reject_reparse(path: &Path) -> Result<(), ()> {
    let metadata = std::fs::symlink_metadata(path).map_err(|_| ())?;
    if metadata.file_type().is_symlink() {
        Err(())
    } else {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mod_host::{
        host::Host,
        import,
        runtime::{InvalidationSink, OriginPolicy},
        store::{retry_reopen_while_busy, REOPEN_BUSY_DEADLINE},
        trust::Pin,
    };
    use semver::Version;
    use serde_json::json;
    use std::fs;
    use std::path::Path;
    use tauri::http::Response;

    /// Policy for a response that has no validated mod scope. No `'self'` and no
    /// host source, so a sandboxed document cannot load anything.
    const UNSCOPED_CSP: &str = "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src 'none'; connect-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'";

    fn header<'a>(response: &'a Response<Vec<u8>>, name: &str) -> &'a str {
        response
            .headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
            .unwrap_or("")
    }

    /// Platform URL form the webview requests, matching `mod_ui_url`. The
    /// trailing slash is the CSP prefix that WebKitGTK matches for nested assets.
    fn scoped_csp(id: &str, version: &str) -> String {
        #[cfg(windows)]
        let origin = "http://modora-mod.localhost";
        #[cfg(not(windows))]
        let origin = "modora-mod://localhost";
        let source = format!("{origin}/{id}/{version}/");
        format!(
            "default-src 'none'; script-src {source}; style-src {source} 'unsafe-inline'; img-src {source} data:; font-src {source}; connect-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'"
        )
    }

    fn assert_security_headers(response: &Response<Vec<u8>>, csp: &str) {
        assert_eq!(header(response, "x-content-type-options"), "nosniff");
        assert_eq!(header(response, "cache-control"), "no-store");
        assert_eq!(header(response, "content-security-policy"), csp);
        assert!(!header(response, "content-security-policy").contains("'self'"));
        assert_eq!(header(response, "referrer-policy"), "no-referrer");
        assert!(response.headers().get("access-control-allow-origin").is_none());
    }

    fn assert_error(response: &Response<Vec<u8>>, status: StatusCode, root: &Path, csp: &str) {
        assert_eq!(response.status(), status);
        assert_eq!(header(response, "content-type"), "text/plain; charset=utf-8");
        assert_security_headers(response, csp);
        let text = std::str::from_utf8(response.body()).unwrap();
        assert!(text.len() <= 64, "error body too long: {text:?}");
        assert!(!text.contains(&root.display().to_string()));
        assert!(!text.contains('/'));
        assert!(!text.contains('\\'));
        assert!(!text.contains("E_"));
    }

    fn extension_files() -> Vec<(&'static str, &'static [u8])> {
        vec![
            (
                "ui/index.html",
                br#"<!doctype html><link rel="stylesheet" href="assets/style.css"><script src="app.js"></script>"#.as_slice(),
            ),
            ("ui/assets/style.css", b"body { color: blue; }".as_slice()),
            ("ui/app.js", b"console.log('v');".as_slice()),
            ("ui/icon.svg", b"<svg xmlns='http://www.w3.org/2000/svg'/>".as_slice()),
            ("ui/pic.png", b"\x89PNG\r\n\x1a\n".as_slice()),
            ("ui/pic.webp", b"RIFF\x00\x00\x00\x00WEBP".as_slice()),
            ("ui/font.woff2", b"wOF2\x00\x00".as_slice()),
            ("ui/data.json", b"{\"ok\":true}".as_slice()),
        ]
    }

    fn v5_manifest(id: &str, version: &str, files: &[(&str, &[u8])]) -> Vec<u8> {
        let entry = files
            .iter()
            .find(|(path, _)| path.ends_with(".html"))
            .unwrap()
            .0;
        serde_json::to_vec(&json!({
            "schemaVersion": 5,
            "kind": "screens",
            "id": id,
            "version": version,
            "hostApi": {"min": "1.0.0", "max": "1.0.0"},
            "capabilities": ["ui.screens", "companion.profile"],
            "settings": {},
            "screen": {
                "id": "list",
                "title": "Fixture",
                "titleField": "name",
                "maxRecords": 8,
                "fields": [{"id": "name", "label": "Name", "type": "string", "maxLength": 80, "default": ""}],
                "actions": ["create", "edit", "delete", "select"]
            },
            "ui": {
                "entry": entry,
                "files": files.iter().map(|(path, bytes)| json!({
                    "path": path,
                    "sha256": import::sha256(bytes),
                    "bytes": bytes.len(),
                })).collect::<Vec<_>>()
            }
        }))
        .unwrap()
    }

    struct HostFixture {
        dir: tempfile::TempDir,
        host: Host,
        root: PathBuf,
        id: String,
    }

    impl HostFixture {
        fn installed(files: &[(&str, &[u8])]) -> Self {
            let dir = tempfile::tempdir().unwrap();
            let root = dir.path().join("host");
            let package = dir.path().join("package");
            for (path, bytes) in files {
                let destination = package.join(path);
                fs::create_dir_all(destination.parent().unwrap()).unwrap();
                fs::write(destination, bytes).unwrap();
            }
            let id = "fixture.ui";
            let version = "1.0.0";
            let bytes = v5_manifest(id, version, files);
            let manifest_path = package.join("mod.json");
            fs::write(&manifest_path, &bytes).unwrap();
            let pin = Pin {
                id: id.to_owned(),
                version: Version::parse(version).unwrap(),
                digest: import::sha256(&bytes),
            };
            let mut host = Host::open(&root, vec![pin]).unwrap();
            host.install(&manifest_path, 1, 0).unwrap();
            Self {
                dir,
                host,
                root,
                id: id.to_owned(),
            }
        }

        fn active(files: &[(&str, &[u8])]) -> Self {
            let mut fixture = Self::installed(files);
            let revision = fixture.host.get_snapshot().revision;
            fixture.host.activate(&fixture.id, revision).unwrap();
            fixture
        }
    }

    fn serve_fixture(fixture: &HostFixture, uri: &str, method: &str) -> Response<Vec<u8>> {
        serve(uri, method, |id, version| {
            fixture.host.active_ui_bundle(id, version)
        })
    }

    fn manual_bundle(files: &[(&str, &[u8])]) -> (tempfile::TempDir, PathBuf, UiSpec) {
        let dir = tempfile::tempdir().unwrap();
        let ui = dir.path().join("ui");
        fs::create_dir_all(&ui).unwrap();
        for (path, bytes) in files {
            let relative = manifest::ui_relative(path).unwrap();
            let destination = ui.join(relative);
            fs::create_dir_all(destination.parent().unwrap()).unwrap();
            fs::write(destination, bytes).unwrap();
        }
        let spec = UiSpec {
            entry: "ui/index.html".to_owned(),
            files: files
                .iter()
                .map(|(path, bytes)| UiFile {
                    path: (*path).to_owned(),
                    sha256: import::sha256(bytes),
                    bytes: bytes.len() as u64,
                })
                .collect(),
        };
        let root = fs::canonicalize(&ui).unwrap();
        (dir, root, spec)
    }

    #[test]
    fn csp_is_the_exact_required_policy() {
        assert_eq!(SCHEME, "modora-mod");
        let response = serve(
            "modora-mod://localhost/fixture.ui/1.0.0/index.html",
            "GET",
            |_, _| Ok(None),
        );
        assert_eq!(
            header(&response, "content-security-policy"),
            scoped_csp("fixture.ui", "1.0.0")
        );
        assert!(!header(&response, "content-security-policy").contains("'self'"));
    }

    #[test]
    fn csp_uses_the_requested_scope_and_rejects_header_injection() {
        let root = Path::new("/fixture-root");
        let build = serve(
            "modora-mod://localhost/fixture.ui/1.2.3-alpha.1+build.01/index.html",
            "GET",
            |_, _| Ok(None),
        );
        assert_error(
            &build,
            StatusCode::NOT_FOUND,
            root,
            &scoped_csp("fixture.ui", "1.2.3-alpha.1+build.01"),
        );
        assert_eq!(
            content_security_policy("fixture.ui", "1.2.3-alpha.1+build.01").as_deref(),
            Some(scoped_csp("fixture.ui", "1.2.3-alpha.1+build.01").as_str())
        );
        for (id, version) in [
            ("fixture.ui; script-src *", "1.0.0"),
            ("fixture.ui", "1.0.0; script-src *"),
            ("fixture.ui", "1.0.0 script-src *"),
            ("evil id", "1.0.0"),
            ("fixture.ui", "1.0.0\r\nX-Injected: 1"),
        ] {
            assert!(
                content_security_policy(id, version).is_none(),
                "injected scope must not become a policy: {id:?} {version:?}"
            );
        }
        for uri in [
            "modora-mod://localhost/fixture.ui;%20script-src%20*/1.0.0/index.html",
            "modora-mod://localhost/fixture.ui/1.0.0%3B%20script-src%20*/index.html",
            "modora-mod://localhost/fixture.ui/1.0.0%20evil/index.html",
        ] {
            let response = serve(uri, "GET", |_, _| panic!("resolver must not run for {uri}"));
            assert_error(&response, StatusCode::BAD_REQUEST, root, UNSCOPED_CSP);
            let csp = header(&response, "content-security-policy");
            assert!(!csp.contains("script-src *"), "{uri} reflected into {csp}");
            assert!(!csp.contains("evil"), "{uri} reflected into {csp}");
            assert!(!csp.contains("'self'"), "{uri} kept 'self' in {csp}");
        }
    }

    #[test]
    fn serves_entry_and_every_allowed_content_type_with_exact_headers() {
        let files = extension_files();
        let fixture = HostFixture::active(&files);
        let cases = [
            ("index.html", "text/html; charset=utf-8"),
            ("assets/style.css", "text/css; charset=utf-8"),
            ("app.js", "text/javascript; charset=utf-8"),
            ("icon.svg", "image/svg+xml"),
            ("pic.png", "image/png"),
            ("pic.webp", "image/webp"),
            ("font.woff2", "font/woff2"),
            ("data.json", "application/json"),
        ];
        for (relative, content_type) in cases {
            let uri = format!("modora-mod://localhost/fixture.ui/1.0.0/{relative}");
            let response = serve_fixture(&fixture, &uri, "GET");
            assert_eq!(response.status(), StatusCode::OK, "{uri}");
            assert_eq!(header(&response, "content-type"), content_type, "{uri}");
            assert_security_headers(&response, &scoped_csp("fixture.ui", "1.0.0"));
            let expected = files
                .iter()
                .find(|(path, _)| *path == format!("ui/{relative}"))
                .unwrap()
                .1;
            assert_eq!(response.body().as_slice(), expected, "{uri}");
        }
    }

    #[test]
    fn nested_ui_prefixed_file_keeps_distinct_bytes_and_serves_nested_path() {
        let files = [
            ("ui/index.html", b"<!doctype html><html></html>".as_slice()),
            ("ui/app.js", b"console.log('top');".as_slice()),
            ("ui/ui/app.js", b"console.log('nested');".as_slice()),
        ];
        let fixture = HostFixture::active(&files);
        let package = fixture.root.join("packages/fixture.ui/1.0.0");
        assert_eq!(fs::read(package.join("ui/app.js")).unwrap(), files[1].1);
        assert_eq!(fs::read(package.join("ui/ui/app.js")).unwrap(), files[2].1);
        let top = serve_fixture(&fixture, "modora-mod://localhost/fixture.ui/1.0.0/app.js", "GET");
        let nested = serve_fixture(&fixture, "modora-mod://localhost/fixture.ui/1.0.0/ui/app.js", "GET");
        assert_eq!(top.status(), StatusCode::OK);
        assert_eq!(nested.status(), StatusCode::OK);
        assert_eq!(top.body().as_slice(), files[1].1);
        assert_eq!(nested.body().as_slice(), files[2].1);
    }

    #[test]
    fn accepts_both_documented_url_forms() {
        let fixture = HostFixture::active(&extension_files());
        let custom = serve_fixture(
            &fixture,
            "modora-mod://localhost/fixture.ui/1.0.0/index.html",
            "GET",
        );
        let windows = serve_fixture(
            &fixture,
            "http://modora-mod.localhost/fixture.ui/1.0.0/index.html",
            "GET",
        );
        let expected = scoped_csp("fixture.ui", "1.0.0");
        for response in [&custom, &windows] {
            assert_eq!(response.status(), StatusCode::OK);
            assert_security_headers(response, &expected);
            assert_eq!(header(response, "content-type"), "text/html; charset=utf-8");
        }
        #[cfg(not(windows))]
        {
            assert!(expected.starts_with(
                "default-src 'none'; script-src modora-mod://localhost/fixture.ui/1.0.0/"
            ));
            assert!(!expected.contains("http://modora-mod.localhost"));
        }
        assert_eq!(custom.body(), windows.body());
    }

    #[test]
    fn mod_ui_url_builds_the_platform_form_and_maps_manifest_paths() {
        #[cfg(not(windows))]
        let base = "modora-mod://localhost";
        #[cfg(windows)]
        let base = "http://modora-mod.localhost";
        assert_eq!(
            mod_ui_url("fixture.ui", "1.0.0", "ui/index.html"),
            Some(format!("{base}/fixture.ui/1.0.0/index.html"))
        );
        assert_eq!(
            mod_ui_url("fixture.ui", "1.0.0", "ui/assets/style.css"),
            Some(format!("{base}/fixture.ui/1.0.0/assets/style.css"))
        );
        assert_eq!(
            mod_ui_url("fixture.ui", "1.0.0", "ui/a b.js"),
            Some(format!("{base}/fixture.ui/1.0.0/a%20b.js"))
        );
        assert_eq!(mod_ui_url("fixture.ui", "1.0.0", "index.html"), None);
        assert_eq!(mod_ui_url("Bad.Id", "1.0.0", "ui/index.html"), None);
        assert_eq!(mod_ui_url("fixture.ui", "nope", "ui/index.html"), None);
        assert_eq!(
            mod_ui_url("fixture.ui", "1.0.0", "ui/%2e%2e/x.js"),
            Some(format!("{base}/fixture.ui/1.0.0/%252e%252e/x.js"))
        );
        assert_eq!(mod_ui_url("fixture.ui", "1.0.0", "ui/../x.js"), None);
    }

    #[test]
    fn percent_decodes_declared_paths_without_allowing_separators() {
        let (_dir, root, spec) = manual_bundle(&[
            ("ui/index.html", b"<html></html>"),
            ("ui/a b.js", b"console.log('space');"),
        ]);
        let response = serve(
            "modora-mod://localhost/fixture.ui/1.0.0/a%20b.js",
            "GET",
            |_, _| Ok(Some((root.clone(), spec.clone()))),
        );
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.body().as_slice(), b"console.log('space');");
    }

    #[test]
    fn rejects_unsafe_malformed_and_foreign_request_paths() {
        let root = Path::new("/fixture-root");
        for uri in [
            "modora-mod://localhost/fixture.ui/1.0.0/../mod.json",
            "modora-mod://localhost/fixture.ui/1.0.0/%2e%2e/mod.json",
            "modora-mod://localhost/fixture.ui/1.0.0/%2E%2E/mod.json",
            "modora-mod://localhost/fixture.ui/1.0.0/assets/%2f..%2f..%2fmod.json",
            "modora-mod://localhost/fixture.ui/1.0.0/..%2fmod.json",
            "modora-mod://localhost/fixture.ui/1.0.0/..%5cmod.json",
            "modora-mod://localhost/fixture.ui/1.0.0/..\\mod.json",
            "modora-mod://localhost/fixture.ui/1.0.0/app.js%00.html",
            "modora-mod://localhost/fixture.ui/1.0.0/a//b.js",
            "modora-mod://localhost/fixture.ui/1.0.0//etc/passwd",
            "modora-mod://localhost/fixture.ui/1.0.0/./index.html",
            "modora-mod://localhost/fixture.ui/1.0.0",
            "modora-mod://localhost/fixture.ui/1.0.0/",
            "modora-mod://localhost/fixture.ui/1.0.0/index.exe",
            "modora-mod://localhost/fixture.ui/1.0.0/index.html?x=1",
            "modora-mod://localhost/fixture.ui/1.0.0/index.html#frag",
            "modora-mod://localhost/fixture.ui/1.0.0/%zz",
            "modora-mod://localhost/fixture.ui/1.0.0/foo:bar.js",
            "modora-mod://evil/fixture.ui/1.0.0/index.html",
            "http://modora-mod.localhost.evil/fixture.ui/1.0.0/index.html",
            "https://modora-mod.localhost/fixture.ui/1.0.0/index.html",
            "http://modora-mod.localhost:8080/fixture.ui/1.0.0/index.html",
            "tauri://localhost/fixture.ui/1.0.0/index.html",
            "/fixture.ui/1.0.0/index.html",
            "modora-mod://localhost/Bad.Id/1.0.0/index.html",
            "modora-mod://localhost/fixture.ui/1.0/index.html",
        ] {
            let response = serve(uri, "GET", |_, _| panic!("resolver must not run for {uri}"));
            assert_error(&response, StatusCode::BAD_REQUEST, root, UNSCOPED_CSP);
        }
    }

    #[test]
    fn rejects_non_get_methods_before_touching_any_bundle() {
        let root = Path::new("/fixture-root");
        for method in ["POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"] {
            let response = serve(
                "modora-mod://localhost/fixture.ui/1.0.0/index.html",
                method,
                |_, _| panic!("resolver must not run for method {method}"),
            );
            assert_error(&response, StatusCode::METHOD_NOT_ALLOWED, root, UNSCOPED_CSP);
        }
    }

    #[test]
    fn undeclared_on_disk_files_are_404_and_never_served() {
        let (_dir, root, spec) = manual_bundle(&[("ui/index.html", b"<html></html>")]);
        fs::write(root.join("extra.js"), b"undeclared").unwrap();
        let response = serve(
            "modora-mod://localhost/fixture.ui/1.0.0/extra.js",
            "GET",
            |_, _| Ok(Some((root.clone(), spec.clone()))),
        );
        assert_error(
            &response,
            StatusCode::NOT_FOUND,
            &root,
            &scoped_csp("fixture.ui", "1.0.0"),
        );
        let entry = serve(
            "modora-mod://localhost/fixture.ui/1.0.0/index.html",
            "GET",
            |_, _| Ok(Some((root.clone(), spec.clone()))),
        );
        assert_eq!(entry.status(), StatusCode::OK);
    }

    #[test]
    fn resolver_errors_are_500_and_inactive_or_unknown_are_404() {
        let root = Path::new("/fixture-root");
        let uri = "modora-mod://localhost/fixture.ui/1.0.0/index.html";
        let error = serve(uri, "GET", |_, _| Err("E_DIGEST"));
        assert_error(
            &error,
            StatusCode::INTERNAL_SERVER_ERROR,
            root,
            &scoped_csp("fixture.ui", "1.0.0"),
        );
        let missing = serve(uri, "GET", |_, _| Ok(None));
        assert_error(
            &missing,
            StatusCode::NOT_FOUND,
            root,
            &scoped_csp("fixture.ui", "1.0.0"),
        );
    }

    #[test]
    fn serves_only_the_active_version_of_an_installed_mod() {
        let mut fixture = HostFixture::installed(&extension_files());
        let entry = "modora-mod://localhost/fixture.ui/1.0.0/index.html";
        let wrong_version = "modora-mod://localhost/fixture.ui/1.0.1/index.html";
        let unknown_mod = "modora-mod://localhost/fixture.other/1.0.0/index.html";
        let inactive = serve_fixture(&fixture, entry, "GET");
        assert_error(
            &inactive,
            StatusCode::NOT_FOUND,
            &fixture.root,
            &scoped_csp("fixture.ui", "1.0.0"),
        );
        let revision = fixture.host.get_snapshot().revision;
        fixture.host.activate(&fixture.id, revision).unwrap();
        assert_eq!(
            serve_fixture(&fixture, entry, "GET").status(),
            StatusCode::OK
        );
        let wrong = serve_fixture(&fixture, wrong_version, "GET");
        assert_error(
            &wrong,
            StatusCode::NOT_FOUND,
            &fixture.root,
            &scoped_csp("fixture.ui", "1.0.1"),
        );
        let unknown = serve_fixture(&fixture, unknown_mod, "GET");
        assert_error(
            &unknown,
            StatusCode::NOT_FOUND,
            &fixture.root,
            &scoped_csp("fixture.other", "1.0.0"),
        );
        let revision = fixture.host.get_snapshot().revision;
        fixture.host.deactivate(&fixture.id, revision).unwrap();
        let after = serve_fixture(&fixture, entry, "GET");
        assert_error(
            &after,
            StatusCode::NOT_FOUND,
            &fixture.root,
            &scoped_csp("fixture.ui", "1.0.0"),
        );
    }

    #[test]
    fn rejects_content_tampered_after_activation_even_with_same_length() {
        let fixture = HostFixture::active(&extension_files());
        let stored = fixture.root.join("packages/fixture.ui/1.0.0/ui/app.js");
        let original = fs::read(&stored).unwrap();
        let mut tampered = original.clone();
        tampered[0] ^= 1;
        assert_eq!(tampered.len(), original.len());
        fs::write(&stored, &tampered).unwrap();
        let response = serve_fixture(
            &fixture,
            "modora-mod://localhost/fixture.ui/1.0.0/app.js",
            "GET",
        );
        assert_error(
            &response,
            StatusCode::INTERNAL_SERVER_ERROR,
            &fixture.root,
            &scoped_csp("fixture.ui", "1.0.0"),
        );
    }

    #[test]
    fn serve_rechecks_declared_bytes_and_digest_even_if_resolver_does_not() {
        let (_dir, root, spec) = manual_bundle(&[
            ("ui/index.html", b"<html></html>"),
            ("ui/app.js", b"console.log('v');"),
        ]);
        fs::write(root.join("app.js"), b"console.log('x');").unwrap();
        let response = serve(
            "modora-mod://localhost/fixture.ui/1.0.0/app.js",
            "GET",
            |_, _| Ok(Some((root.clone(), spec.clone()))),
        );
        assert_error(
            &response,
            StatusCode::INTERNAL_SERVER_ERROR,
            &root,
            &scoped_csp("fixture.ui", "1.0.0"),
        );
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlink_swapped_in_place_after_activation_or_resolution() {
        use std::os::unix::fs::symlink;

        let fixture = HostFixture::active(&extension_files());
        let stored = fixture.root.join("packages/fixture.ui/1.0.0/ui/app.js");
        let original = fs::read(&stored).unwrap();
        let outside = fixture.dir.path().join("outside.js");
        fs::write(&outside, &original).unwrap();
        fs::remove_file(&stored).unwrap();
        symlink(&outside, &stored).unwrap();
        let response = serve_fixture(
            &fixture,
            "modora-mod://localhost/fixture.ui/1.0.0/app.js",
            "GET",
        );
        assert_error(
            &response,
            StatusCode::INTERNAL_SERVER_ERROR,
            &fixture.root,
            &scoped_csp("fixture.ui", "1.0.0"),
        );

        let (dir, root, spec) = manual_bundle(&[
            ("ui/index.html", b"<html></html>"),
            ("ui/app.js", b"console.log('v');"),
        ]);
        let outside = dir.path().join("outside.js");
        fs::write(&outside, b"console.log('v');").unwrap();
        fs::remove_file(root.join("app.js")).unwrap();
        symlink(&outside, root.join("app.js")).unwrap();
        let response = serve(
            "modora-mod://localhost/fixture.ui/1.0.0/app.js",
            "GET",
            |_, _| Ok(Some((root.clone(), spec.clone()))),
        );
        assert_error(
            &response,
            StatusCode::INTERNAL_SERVER_ERROR,
            &root,
            &scoped_csp("fixture.ui", "1.0.0"),
        );
    }

    #[cfg(unix)]
    #[test]
    fn rejects_intermediate_directory_symlink_at_serve_time_without_path_leak() {
        use std::os::unix::fs::symlink;

        let dir = tempfile::tempdir().unwrap();
        let ui = dir.path().join("ui");
        fs::create_dir_all(&ui).unwrap();
        let index = b"<html></html>";
        let style = b"body { color: red; }";
        fs::write(ui.join("index.html"), index).unwrap();
        let outside = dir.path().join("outside-assets");
        fs::create_dir_all(&outside).unwrap();
        fs::write(outside.join("style.css"), style).unwrap();
        symlink(&outside, ui.join("assets")).unwrap();
        let root = fs::canonicalize(&ui).unwrap();
        let spec = UiSpec {
            entry: "ui/index.html".to_owned(),
            files: vec![
                UiFile {
                    path: "ui/index.html".to_owned(),
                    sha256: import::sha256(index),
                    bytes: index.len() as u64,
                },
                UiFile {
                    path: "ui/assets/style.css".to_owned(),
                    sha256: import::sha256(style),
                    bytes: style.len() as u64,
                },
            ],
        };
        let response = serve(
            "modora-mod://localhost/fixture.ui/1.0.0/assets/style.css",
            "GET",
            |_, _| Ok(Some((root.clone(), spec.clone()))),
        );
        assert_error(
            &response,
            StatusCode::INTERNAL_SERVER_ERROR,
            &root,
            &scoped_csp("fixture.ui", "1.0.0"),
        );
    }

    fn open_state(root: &Path) -> ModHostState {
        // A concurrently running process test can fork while our fixture's
        // registry.lock descriptor is open; the child keeps that duplicate
        // until it execs, so an immediate reopen can observe E_BUSY. Reuse the
        // codebase's bounded reopen retry and surface any other startup error.
        retry_reopen_while_busy(root, REOPEN_BUSY_DEADLINE, || {
            let state = ModHostState::start(
                root,
                false,
                OriginPolicy::for_tests(&[]),
                std::sync::Arc::new(NoopSink),
            );
            match state.active_ui_bundle("fixture.ui", "1.0.0") {
                Err(error) => Err(error),
                Ok(_) => Ok(state),
            }
        })
    }

    fn state_from_fixture(fixture: HostFixture) -> (tempfile::TempDir, PathBuf, ModHostState) {
        let HostFixture {
            dir, host, root, ..
        } = fixture;
        drop(host);
        let state = open_state(&root);
        (dir, root, state)
    }

    #[test]
    fn runtime_handler_serves_cached_spec_without_bundle_hashing_under_the_lock() {
        let (_dir, root, state) = state_from_fixture(HostFixture::active(&extension_files()));
        let app = root.join("packages/fixture.ui/1.0.0/ui/app.js");
        fs::write(&app, b"tampered").unwrap();
        let index_request = Request::builder()
            .method("GET")
            .uri("modora-mod://localhost/fixture.ui/1.0.0/index.html")
            .body(Vec::new())
            .unwrap();
        let index = handle(&state, &index_request);
        assert_eq!(
            index.status(),
            StatusCode::OK,
            "status={} body={:?}",
            index.status(),
            String::from_utf8_lossy(index.body())
        );
        assert_eq!(index.body().as_slice(), extension_files()[0].1);

        let app_request = Request::builder()
            .method("GET")
            .uri("modora-mod://localhost/fixture.ui/1.0.0/app.js")
            .body(Vec::new())
            .unwrap();
        let tampered = handle(&state, &app_request);
        assert_error(
            &tampered,
            StatusCode::INTERNAL_SERVER_ERROR,
            &root,
            &scoped_csp("fixture.ui", "1.0.0"),
        );
    }

    #[test]
    fn runtime_handler_releases_the_slot_lock_before_reading_the_file() {
        let (_dir, root, state) = state_from_fixture(HostFixture::active(&extension_files()));
        let response = serve_with(
            "modora-mod://localhost/fixture.ui/1.0.0/index.html",
            "GET",
            |id, version| state.active_ui_bundle(id, version),
            |root, relative, declared| {
                assert!(
                    state.slot_lock_is_free(),
                    "host slot lock must not be held while the declared file is read"
                );
                read_declared_file(root, relative, declared)
            },
        );
        assert_eq!(
            response.status(),
            StatusCode::OK,
            "status={} body={:?}",
            response.status(),
            String::from_utf8_lossy(response.body())
        );
        assert!(root.join("packages/fixture.ui/1.0.0/ui/index.html").exists());
    }

    #[test]
    fn runtime_active_bundle_resolution_does_no_filesystem_io() {
        let (_dir, root, state) = state_from_fixture(HostFixture::active(&extension_files()));
        let ui = root.join("packages/fixture.ui/1.0.0/ui");
        fs::rename(&ui, root.join("moved-ui")).unwrap();
        let (resolved_root, spec) = state
            .active_ui_bundle("fixture.ui", "1.0.0")
            .unwrap_or_else(|error| panic!("cached resolution failed: {error}"))
            .unwrap();
        assert_eq!(resolved_root, ui);
        assert_eq!(spec.entry, "ui/index.html");
    }

    #[test]
    fn startup_still_verifies_the_full_bundle_before_caching_the_spec() {
        let HostFixture {
            dir, host, root, ..
        } = HostFixture::active(&extension_files());
        drop(host);
        let app = root.join("packages/fixture.ui/1.0.0/ui/app.js");
        let original = fs::read(&app).unwrap();
        let mut tampered = original;
        tampered[0] ^= 1;
        fs::write(&app, &tampered).unwrap();
        let state = open_state(&root);
        let request = Request::builder()
            .method("GET")
            .uri("modora-mod://localhost/fixture.ui/1.0.0/index.html")
            .body(Vec::new())
            .unwrap();
        let response = handle(&state, &request);
        assert_error(
            &response,
            StatusCode::NOT_FOUND,
            &root,
            &scoped_csp("fixture.ui", "1.0.0"),
        );
        drop(state);
        drop(dir);
    }

    struct NoopSink;

    impl InvalidationSink for NoopSink {
        fn publish(&self, _revision: u64) {}
    }

    #[test]
    fn runtime_adapter_serves_from_the_live_state_and_applies_startup_errors() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("host");
        let request = Request::builder()
            .method("GET")
            .uri("modora-mod://localhost/fixture.ui/1.0.0/index.html")
            .body(Vec::new())
            .unwrap();
        let state =
            ModHostState::start(&root, false, OriginPolicy::for_tests(&[]), std::sync::Arc::new(NoopSink));
        let response = handle(&state, &request);
        assert_error(
            &response,
            StatusCode::NOT_FOUND,
            &root,
            &scoped_csp("fixture.ui", "1.0.0"),
        );
        drop(state);

        let unavailable_state = ModHostState::unavailable(
            "E_STORAGE",
            OriginPolicy::for_tests(&[]),
            std::sync::Arc::new(NoopSink),
        );
        assert_eq!(
            unavailable_state
                .active_ui_bundle("fixture.ui", "1.0.0")
                .err(),
            Some("E_STORAGE")
        );
        let response = handle(&unavailable_state, &request);
        assert_error(
            &response,
            StatusCode::INTERNAL_SERVER_ERROR,
            &root,
            &scoped_csp("fixture.ui", "1.0.0"),
        );
        let response = unavailable();
        assert_error(&response, StatusCode::INTERNAL_SERVER_ERROR, &root, UNSCOPED_CSP);
    }
}
