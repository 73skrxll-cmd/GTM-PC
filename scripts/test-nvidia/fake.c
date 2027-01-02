// Linux-only NVAPI DRS fixture. Use separate session and persisted state so a
// reload really discards unsaved changes. No NVIDIA driver or SDK is needed.
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <uchar.h>

typedef uint32_t u32;
typedef char16_t utf16;
typedef void *Handle;
typedef struct { u32 version; utf16 name[2048]; u32 gpu, builtin, apps, settings; } Profile;
typedef struct {
    u32 version, builtin;
    utf16 name[2048], friendly[2048], launcher[2048], files[2048];
    u32 flags;
    utf16 commands[2048];
} Application;
typedef struct {
    u32 version;
    utf16 name[2048];
    u32 id, type, location, predefined, valid, preset[1025], value[1025];
} Setting;
typedef struct { Profile info; Application apps[8]; u32 override; } State;
_Static_assert(sizeof(Profile) == 4116 && sizeof(Application) == 20492 &&
               offsetof(Application, commands) == 16396 && sizeof(Setting) == 12320 &&
               offsetof(Setting, value) == 8220, "Unexpected NVAPI layout");

#define GLOBAL ((Handle)2)
#define BASE ((Handle)3)
#define LOCAL ((Handle)4)
#define POWER 0x1057eb71u
#define V3 (0x30000u | 16396)
#define V4 (0x40000u | 20492)
#define REQUIRE(x) do { if (!(x)) { fprintf(stderr, "DRS fixture line %d failed: %s\n", \
    __LINE__, #x); errors++; return -42; } } while (0)

static State saved, session;
static u32 version;
static int saves, mutations, errors, loads;
static char scenario[48], variation[48];
static int is(const char *name) { return strcmp(scenario, name) == 0; }
static int changed(const char *name) { return strcmp(variation, name) == 0; }

static void copy(utf16 *dest, const utf16 *src) {
    while (*src) *dest++ = *src++;
    *dest = 0;
}

void Vary(const char *name) { snprintf(variation, sizeof(variation), "%s", name); }
void Setup(const char *name, int v) {
    snprintf(scenario, sizeof(scenario), "%s", name);
    Vary("");
    version = v == 3 ? V3 : V4;
    loads = mutations = saves = errors = 0;
    memset(&saved, 0, sizeof(saved));
    if (is("missing")) return;
    saved.info = (Profile){.version = 0x10000u | sizeof(Profile), .gpu = 1, .builtin = 1,
                           .apps = is("single") ? 1 : 2, .settings = 11};
    saved.apps[0].version = saved.apps[1].version = version;
    saved.apps[0].builtin = saved.apps[1].builtin = 1;
    copy(saved.info.name, u"Counter-strike 2");
    copy(saved.apps[0].name, is("single") ? u"cs2.exe" : u"bin/cs2.exe");
    copy(saved.apps[1].name, u"csgos2.exe");
    if (is("pubg")) {
        copy(saved.info.name, u"PUBG");
        copy(saved.apps[0].name, u"TSLGAME.EXE");
        copy(saved.apps[1].name, u"TslGame_BE.exe");
    }
    if (is("dota")) {
        copy(saved.info.name, u"Dota 2");
        copy(saved.apps[0].name, u"BIN\\WIN64\\DOTA2.EXE");
        copy(saved.apps[1].name, u"dota2launcher.exe");
    }
    if (is("fortnite") || is("win10") || is("paged") || is("legacyEnum") || is("stalled")) {
        const utf16 *names[] = {
            u"fortnitelauncher.exe", u"fortniteclient-win64-shipping_be.exe",
            u"fortniteclient-win64-shipping_eac_eos.exe", u"fortniteclient.exe",
            u"fortniteclient-win64-shipping.exe", u"fortniteclient-win64-test.exe",
            u"fortniteclient-win64-shipping_eac.exe", u"fortniteclient-win64-shipping_legacy.bin"
        };
        copy(saved.info.name, u"Fortnite");
        saved.info.apps = is("win10") ? 8 : 7;
        if (is("win10")) names[1] = u"FortniteClient-Win64-Shipping_EAC";
        for (u32 i = 0; i < saved.info.apps; i++) {
            saved.apps[i].version = version;
            saved.apps[i].builtin = !(is("win10") && i == 1);
            copy(saved.apps[i].name, names[i]);
        }
    }
    if (is("blank")) saved.apps[1].name[0] = 0;
    if (is("notExe")) { saved.apps[1].builtin = 0; copy(saved.apps[1].name, u"other.bin"); }
    if (is("wild")) copy(saved.apps[1].name, u"*.exe");
    if (is("command") && version == V4) copy(saved.apps[1].commands, u"extra");
    if (is("special")) saved.apps[1].flags = 2;
    if (is("manual")) saved.override = 3;
    if (is("path")) copy(saved.apps[0].name, u"in/cs2.exe");
    if (is("large")) saved.info.apps = 65;
}

// Verify attempted writes as well as persisted state. A forbidden write must
// fail the test even if the caller catches its error and discards the session.
int Verified(int expectedSaves, int expectedMutations) {
    if (!errors && saves == expectedSaves && mutations == expectedMutations) return 1;
    fprintf(stderr, "%s: saves %d/%d, mutations %d/%d, ABI errors %d\n",
            scenario, saves, expectedSaves, mutations, expectedMutations, errors);
    return 0;
}
int Restored(void) {
    return is("missing") ? !saved.info.apps :
        saved.info.builtin && saved.info.settings == 11 && !saved.override;
}

static int ok(void) { return 0; }
static int devices(Handle *list, u32 *count) { list[0] = (Handle)123; *count = 1; return 0; }
static int open_session(Handle *out) { *out = (Handle)1; return 0; }
static int load(Handle s) { session = saved; loads++; return 0; }
static int save(Handle s) { saves++; saved = session; return 0; }
static int global(Handle s, Handle *out) { *out = GLOBAL; return 0; }
static int base(Handle s, Handle *out) { *out = BASE; return 0; }

static int find(Handle s, utf16 *path, Handle *profile, Application *app) {
    if (version == V3 && app->version == V4) return is("win10") ? -5 : -9;
    REQUIRE(app->version == version && *path == '/');
    if (is("ambiguous")) return -182;
    if (!session.info.apps) return -166;
    *profile = is("global") ? GLOBAL : is("base") ? BASE : LOCAL;
    memcpy(app, &session.apps[session.info.apps >= 7 ? 4 : 0], version & 0xffffu);
    return 0;
}
static int details(Handle s, Handle profile, Profile *info) {
    REQUIRE(profile == LOCAL && info->version == (0x10000u | sizeof(Profile)));
    *info = session.info;
    return 0;
}
static int enum_apps(Handle s, Handle profile, u32 index, u32 *count, Application *app) {
    REQUIRE(profile == LOCAL && *count > 0 && *count <= 65);
    const u32 abi = is("legacyEnum") ? V3 : version, stride = abi & 0xffffu;
    if (abi == V3 && app->version == V4) return -9;
    REQUIRE(app->version == abi);
    if (index >= session.info.apps) return -7;
    // Some profiles can only be read from the beginning in one call.
    if (is("fortnite") && index > 0) return -7;
    if (is("oneAtATime") && *count > 1) return -5;
    if (is("transient") && loads == 1) return -1;
    if (is("overrun")) { (*count)++; return 0; }
    if (is("stalled") && index > 0) { *count = 0; return 0; }
    if (is("incomplete") || changed("incomplete")) {
        if (index > 0) return -7;
        *count = 1;
    }
    if ((is("paged") || is("stalled")) && *count > 2) *count = 2;
    if (*count > session.info.apps - index) *count = session.info.apps - index;
    for (u32 n = 0; n < *count; n++) {
        u32 row = index + n;
        if (changed("reordered")) row = session.info.apps - 1 - row;
        if (is("duplicate")) row = 0;
        Application *dest = (Application *)((unsigned char *)app + n * stride);
        REQUIRE(dest->version == abi && row < 8);
        memcpy(dest, &session.apps[row], stride);
        dest->version = abi;
        if (row == 1 && changed("replaced")) copy(dest->name, u"unrelated.exe");
        if (row == 1 && changed("launcher")) copy(dest->launcher, u"new.exe");
    }
    return 0;
}
static int create(Handle s, Profile *info, Handle *profile) {
    REQUIRE(!session.info.apps && info->version == (0x10000u | sizeof(Profile)));
    mutations++;
    session.info = *info;
    *profile = LOCAL;
    return 0;
}
static int associate(Handle s, Handle profile, Application *app) {
    REQUIRE(!session.info.apps && profile == LOCAL && app->version == version);
    mutations++;
    memcpy(session.apps, app, version & 0xffffu);
    session.info.apps = 1;
    return 0;
}

static int read_value(Handle s, Handle profile, u32 id, Setting *out) {
    REQUIRE((profile == GLOBAL || profile == LOCAL) && id == POWER &&
            out->version == (0x10000u | sizeof(Setting)));
    out->id = id;
    out->location = session.override || is("preset") ? 0 : 1;
    out->predefined = is("preset") && !session.override;
    out->valid = is("preset");
    out->preset[0] = 2;
    out->value[0] = session.override ? session.override :
                    is("globalMax") ? 1 : is("preset") ? out->preset[0] : 5;
    return 0;
}
static int write_value(Handle s, Handle profile, Setting *in) {
    REQUIRE(profile == LOCAL && session.info.apps && !session.override && in->id == POWER &&
            in->version == (0x10000u | sizeof(Setting)) && !in->type && in->value[0] == 1);
    mutations++;
    session.override = 1;
    if (!is("preset")) session.info.settings++;
    return 0;
}
static int delete_value(Handle s, Handle profile, u32 id) {
    REQUIRE(profile == LOCAL && session.override == 1 && id == POWER);
    mutations++;
    session.override = 0;
    if (!is("preset")) session.info.settings--;
    return 0;
}
static int delete_profile(Handle s, Handle profile) {
    REQUIRE(profile == LOCAL && !session.info.builtin &&
            session.info.apps == 1 && session.info.settings == 1);
    mutations++;
    memset(&session, 0, sizeof(session));
    return 0;
}

static Handle query(u32 id) {
    switch (id) {
    case 0x0150e828: case 0xd22bdd7e: case 0xdad9cff8: return ok;
    case 0x375dbd6b: return load;
    case 0xfcbc7e14: return save;
    case 0xe5ac921f: return devices;
    case 0x0694d52e: return open_session;
    case 0xda8466a0: return base;
    case 0x617bff9f: return global;
    case 0xeee566b2: return find;
    case 0x61cd6fd6: return details;
    case 0x7fa2173a: return enum_apps;
    case 0xcc176068: return create;
    case 0x4347a9de: return associate;
    case 0x73bf8338: return read_value;
    case 0x577dd202: return write_value;
    case 0x17093206: return delete_profile;
    case 0xe4a26362: return delete_value;
    default: errors++; return NULL;
    }
}
Handle LoadLibraryExW(utf16 *file, Handle reserved, u32 flags) {
    return flags == 0x800u ? (Handle)1 : NULL;
}
Handle GetProcAddress(Handle lib, char *symbol) {
    return strcmp(symbol, "nvapi_QueryInterface") == 0 ? query : NULL;
}
int FreeLibrary(Handle lib) { return 1; }
