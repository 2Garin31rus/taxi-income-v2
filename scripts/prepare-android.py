import json
import os
import re
import shutil
import struct
import sys
import xml.etree.ElementTree as ET
import zlib

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
ANDROID_DIR = os.path.join(ROOT, "android")
NATIVE_DIR = os.path.join(ROOT, "android-native")
WWW_DIR = os.path.join(ROOT, "www")


def load_version_info():
    ver_path = os.path.join(ROOT, "version.json")
    ver_name = "2.0.0"
    base_code = 100
    if os.path.exists(ver_path):
        with open(ver_path, "r", encoding="utf-8") as f:
            data = json.load(f)
        ver_name = str(data.get("versionName") or ver_name).strip()
        base_code = int(data.get("baseCode") or base_code)
    run_num = int(os.environ.get("BUILD_RUN_NUMBER", "1") or "1")
    version_code = base_code + run_num
    return ver_name, version_code, run_num


def write_png(path, width, height, pixel_fn):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    raw = bytearray()
    for y in range(height):
        raw.append(0)
        for x in range(width):
            r, g, b, a = pixel_fn(x, y, width, height)
            raw.extend((r & 255, g & 255, b & 255, a & 255))

    def chunk(tag, body):
        crc = zlib.crc32(tag + body) & 0xFFFFFFFF
        return struct.pack(">I", len(body)) + tag + body + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    idat = zlib.compress(bytes(raw), level=9)
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b"")
    with open(path, "wb") as f:
        f.write(png)


def taxi_icon_pixel(x, y, w, h):
    cx = (w - 1) / 2.0
    cy = (h - 1) / 2.0
    dx = (x - cx) / max(1.0, w * 0.5)
    dy = (y - cy) / max(1.0, h * 0.5)
    if dx * dx + dy * dy > 0.96:
        return (0, 0, 0, 0)
    if dy < -0.15 and abs(dx) < 0.52:
        return (24, 24, 22, 255)
    if -0.15 <= dy <= 0.42 and abs(dx) < 0.72:
        return (242, 194, 48, 255)
    if 0.02 <= dy <= 0.20 and abs(dx - 0.36) < 0.12:
        return (255, 255, 255, 255)
    if 0.02 <= dy <= 0.20 and abs(dx + 0.36) < 0.12:
        return (255, 255, 255, 255)
    return (24, 24, 22, 255)


def generate_icons():
    mipmap_sizes = {
        "mipmap-mdpi": 48,
        "mipmap-hdpi": 72,
        "mipmap-xhdpi": 96,
        "mipmap-xxhdpi": 144,
        "mipmap-xxxhdpi": 192,
    }
    res_dir = os.path.join(ANDROID_DIR, "app", "src", "main", "res")
    for folder, sz in mipmap_sizes.items():
        p = os.path.join(res_dir, folder, "ic_launcher.png")
        write_png(p, sz, sz, taxi_icon_pixel)
        shutil.copyfile(p, os.path.join(res_dir, folder, "ic_launcher_round.png"))
        shutil.copyfile(p, os.path.join(res_dir, folder, "ic_launcher_foreground.png"))
    write_png(os.path.join(WWW_DIR, "icon-192.png"), 192, 192, taxi_icon_pixel)


def copy_native_files():
    src_java = os.path.join(NATIVE_DIR, "java")
    dst_java = os.path.join(ANDROID_DIR, "app", "src", "main", "java")
    if os.path.isdir(src_java):
        shutil.copytree(src_java, dst_java, dirs_exist_ok=True)

    src_res = os.path.join(NATIVE_DIR, "res")
    dst_res = os.path.join(ANDROID_DIR, "app", "src", "main", "res")
    if os.path.isdir(src_res):
        shutil.copytree(src_res, dst_res, dirs_exist_ok=True)

    strings_path = os.path.join(dst_res, "values", "strings.xml")
    os.makedirs(os.path.dirname(strings_path), exist_ok=True)
    with open(strings_path, "w", encoding="utf-8") as f:
        f.write(
            '<?xml version="1.0" encoding="utf-8"?>\n'
            "<resources>\n"
            '    <string name="app_name">Такси доход</string>\n'
            '    <string name="title_activity_main">Такси доход</string>\n'
            '    <string name="package_name">app.taxi.income</string>\n'
            '    <string name="custom_url_scheme">app.taxi.income</string>\n'
            '    <string name="taxi_service_desc">Читает текст экрана заказов Яндекс Про и показывает оценку реального дохода.</string>\n'
            "</resources>\n"
        )

    provider_paths = os.path.join(dst_res, "xml", "provider_paths.xml")
    os.makedirs(os.path.dirname(provider_paths), exist_ok=True)
    with open(provider_paths, "w", encoding="utf-8") as f:
        f.write(
            '<?xml version="1.0" encoding="utf-8"?>\n'
            "<paths>\n"
            '    <cache-path name="updates" path="updates/" />\n'
            '    <external-files-path name="external_files" path="." />\n'
            "</paths>\n"
        )


def patch_manifest(flavor="store"):
    manifest_path = os.path.join(ANDROID_DIR, "app", "src", "main", "AndroidManifest.xml")
    ns = "http://schemas.android.com/apk/res/android"
    tools_ns = "http://schemas.android.com/tools"
    ET.register_namespace("android", ns)
    ET.register_namespace("tools", tools_ns)
    tree = ET.parse(manifest_path)
    root = tree.getroot()

    perms = [
        "android.permission.INTERNET",
    ]
    existing_perms = {el.attrib.get(f"{{{ns}}}name") for el in root.findall("uses-permission")}
    for p in perms:
        if p not in existing_perms:
            el = ET.Element("uses-permission")
            el.attrib[f"{{{ns}}}name"] = p
            root.insert(0, el)

    # REQUEST_INSTALL_PACKAGES should be removed for store flavor (RuStore compliance)
    if flavor == "store":
        for el in root.findall("uses-permission"):
            if el.attrib.get(f"{{{ns}}}name") == "android.permission.REQUEST_INSTALL_PACKAGES":
                el.attrib[f"{{{tools_ns}}}node"] = "remove"
                break

    app = root.find("application")
    if app is not None:
        app.attrib[f"{{{ns}}}usesCleartextTraffic"] = "true"
        svc_name = "app.taxi.income.TaxiService"
        has_svc = any(el.attrib.get(f"{{{ns}}}name") == svc_name for el in app.findall("service"))
        if not has_svc:
            svc = ET.SubElement(app, "service")
            svc.attrib[f"{{{ns}}}name"] = svc_name
            svc.attrib[f"{{{ns}}}permission"] = "android.permission.BIND_ACCESSIBILITY_SERVICE"
            svc.attrib[f"{{{ns}}}exported"] = "true"
            if_el = ET.SubElement(svc, "intent-filter")
            act = ET.SubElement(if_el, "action")
            act.attrib[f"{{{ns}}}name"] = "android.accessibilityservice.AccessibilityService"
            md = ET.SubElement(svc, "meta-data")
            md.attrib[f"{{{ns}}}name"] = "android.accessibilityservice"
            md.attrib[f"{{{ns}}}resource"] = "@xml/taxi_service"

        fp_auth = "app.taxi.income.fileprovider"
        has_fp = any(el.attrib.get(f"{{{ns}}}authorities") == fp_auth for el in app.findall("provider"))
        if not has_fp:
            fp = ET.SubElement(app, "provider")
            fp.attrib[f"{{{ns}}}name"] = "androidx.core.content.FileProvider"
            fp.attrib[f"{{{ns}}}authorities"] = fp_auth
            fp.attrib[f"{{{ns}}}exported"] = "false"
            fp.attrib[f"{{{ns}}}grantUriPermissions"] = "true"
            m2 = ET.SubElement(fp, "meta-data")
            m2.attrib[f"{{{ns}}}name"] = "android.support.FILE_PROVIDER_PATHS"
            m2.attrib[f"{{{ns}}}resource"] = "@xml/provider_paths"

    tree.write(manifest_path, encoding="utf-8", xml_declaration=True)


def patch_gradle_and_web(ver_name, version_code, flavor="store"):
    gradle_path = os.path.join(ANDROID_DIR, "app", "build.gradle")
    with open(gradle_path, "r", encoding="utf-8") as f:
        g = f.read()

    # Add productFlavors if not present
    if "productFlavors" not in g:
        flavors_block = """
    flavorDimensions "distribution"
    productFlavors {
        store {
            dimension "distribution"
            applicationIdSuffix ".store"
        }
        sideload {
            dimension "distribution"
            applicationIdSuffix ".sideload"
        }
    }
"""
        g = re.sub(r"(android\s*\{[\s\S]*?compileSdkVersion\s+\d+[\s\S]*?defaultConfig\s*\{)", r"\1" + flavors_block + "\n", g, count=1)

    g = re.sub(r"versionCode\s+\d+", f"versionCode {version_code}", g)
    g = re.sub(r'versionName\s+"[^"]*"', f'versionName "{ver_name}"', g)

    if "signingConfigs" not in g:
        signing_block = """
    signingConfigs {
        release {
            def ksPath = System.getenv("KEYSTORE_FILE")
            if (ksPath) {
                storeFile file(ksPath)
                storePassword System.getenv("KEYSTORE_PASS")
                keyAlias System.getenv("KEY_ALIAS")
                keyPassword System.getenv("KEY_PASS")
            }
        }
    }
"""
        g = re.sub(r"(buildTypes\s*\{)", signing_block + r"\n    \1", g, count=1)

    if "signingConfig signingConfigs.release" not in g:
        g = re.sub(
            r"(buildTypes\s*\{[\s\S]*?release\s*\{)",
            r"\1\n            signingConfig signingConfigs.release",
            g,
            count=1,
        )

    with open(gradle_path, "w", encoding="utf-8") as f:
        f.write(g)

    app_js = os.path.join(ANDROID_DIR, "app", "src", "main", "assets", "public", "app.js")
    if os.path.exists(app_js):
        with open(app_js, "r", encoding="utf-8") as f:
            js = f.read()
        repo_slug = os.environ.get("REPO_SLUG", "")
        is_private = os.environ.get("IS_PRIVATE", "false").lower()
        upd_token = os.environ.get("UPDATE_TOKEN", "")
        manifest_url = os.environ.get("UPDATE_MANIFEST_URL", "")
        replacements = {
            "__REPO_SLUG__": repo_slug,
            "__BUILD_RUN__": str(version_code),
            "__VERSION_NAME__": ver_name,
            "__IS_PRIVATE__": is_private,
            "__UPDATE_TOKEN__": upd_token,
            "__UPDATE_MANIFEST_URL__": manifest_url,
        }
        for k, v in replacements.items():
            js = js.replace(k, v.replace("\\", "\\\\").replace('"', '\\"'))
        with open(app_js, "w", encoding="utf-8") as f:
            f.write(js)


def main():
    import argparse
    parser = argparse.ArgumentParser(description="Prepare Android build")
    parser.add_argument("--flavor", choices=["store", "sideload"], default="store", help="Build flavor")
    args = parser.parse_args()

    ver_name, version_code, run_num = load_version_info()
    print(f"Preparing Android: versionName={ver_name}, versionCode={version_code} (run={run_num}), flavor={args.flavor}")
    generate_icons()
    copy_native_files()
    patch_manifest(args.flavor)
    patch_gradle_and_web(ver_name, version_code, args.flavor)


if __name__ == "__main__":
    main()
