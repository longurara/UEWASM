/* Media Foundation (MFPlat) for Unreal's Electra decoders.
   ElectraCodecs' H.264/H.265 "DX" decoders enumerate the Windows sync decoder MFTs through
   MFTEnumEx and drive them with IMFTransform / IMFMediaType / IMFSample / IMFMediaBuffer;
   Electra's audio decoders use the same interfaces on AAC/MP3 decoder MFTs.  This file provides
   those objects backed by browser WebCodecs (see uew_mf_* in runtime/web/uew_host.js). */
#include "host.h"
#include "com.h"
unsigned sched_current_id(void);

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define MFLOG(...) do { if (mf_dbg()) host_log("[mf] " __VA_ARGS__); } while (0)
#define HRET(v) do { RET(v); return; } while (0)
static int mf_dbg(void) { static int v = -1; if (v < 0) v = host_query_flag("mfdebug"); return v; }

/* MF_ATTRIBUTE_TYPE values are the PROPVARIANT vt values */
enum { AT_U32 = 19, AT_U64 = 21, AT_DBL = 5, AT_GUID = 72, AT_STR = 31, AT_BLOB = 0x1011, AT_UNK = 13 };

typedef struct { uint8_t k[16]; int type; uint32_t u32; uint64_t u64; double d; uint8_t g[16]; uint64_t mem; uint32_t len; } AEnt;
typedef struct { AEnt e[64]; int n; } Attrs;

static void hex16(const uint8_t* b, char* o) { static const char* h = "0123456789abcdef"; for (int i = 0; i < 16; i++) { o[2 * i] = h[b[i] >> 4]; o[2 * i + 1] = h[b[i] & 15]; } o[32] = 0; }

static const uint8_t G_UNK[16] = { 0, 0, 0, 0, 0, 0, 0, 0, 0xc0, 0, 0, 0, 0, 0, 0, 0x46 };
static int guid_eq(const uint8_t* a, const uint8_t* b) { return !memcmp(a, b, 16); }
static int guid_at(uint64_t p) { return p && p != (uint64_t)-1; }

/* standard MF attribute keys and media subtypes */
static const uint8_t K_MAJOR[16] = { 0x8e, 0xa1, 0xeb, 0x48, 0xc9, 0xf8, 0x87, 0x46, 0xbf, 0x11, 0x0a, 0x74, 0xc9, 0xf9, 0x6a, 0x8f };
static const uint8_t K_SUBTYPE[16] = { 0x9a, 0x4c, 0xe3, 0xf7, 0xe8, 0x42, 0x14, 0x47, 0xb7, 0x4b, 0xcb, 0x29, 0xd7, 0x2c, 0x35, 0xe5 };
static const uint8_t K_FRAMESIZE[16] = { 0x3d, 0xc3, 0x52, 0x16, 0xb2, 0xd6, 0x12, 0x40, 0xb8, 0x34, 0x72, 0x03, 0x08, 0x49, 0xa3, 0x7d };
static const uint8_t K_SEQHDR[16] = { 0xe7, 0x6d, 0x03, 0x3c, 0xd0, 0x3a, 0x9e, 0x4c, 0x92, 0x16, 0xee, 0x6d, 0x6a, 0xc2, 0xec, 0xb3 };
static const uint8_t K_USERDATA[16] = { 0x5f, 0x76, 0xbc, 0xb6, 0x3b, 0x4c, 0xa4, 0x40, 0xbd, 0x51, 0x25, 0x35, 0xb6, 0x6f, 0xe0, 0x9d };
static const uint8_t G_VIDEO[16] = { 0x76, 0x69, 0x64, 0x73, 0, 0, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71 };
static const uint8_t G_AUDIO[16] = { 0x61, 0x75, 0x64, 0x73, 0, 0, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71 };
static const uint8_t G_H264[16] = { 0x48, 0x32, 0x36, 0x34, 0, 0, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71 };
static const uint8_t G_H265[16] = { 0x48, 0x32, 0x36, 0x35, 0, 0, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71 };
static const uint8_t G_NV12[16] = { 0x4e, 0x56, 0x31, 0x32, 0, 0, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71 };
static const uint8_t G_RGB32[16] = { 0x00, 0x00, 0x00, 0x00, 0, 0, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71 };
static const uint8_t G_FLOAT[16] = { 0x03, 0, 0, 0, 0, 0, 0x10, 0, 0x80, 0, 0, 0xaa, 0, 0x38, 0x9b, 0x71 };
static const uint8_t G_PCM[16] = { 0x01, 0x00, 0x00, 0x00, 0, 0, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71 };
static const uint8_t K_AUDIO_CH[16] = { 0xf5, 0x8b, 0xe4, 0x37, 0x5e, 0x64, 0x5b, 0x4c, 0x89, 0xde, 0xad, 0xa9, 0xe2, 0x9b, 0x69, 0x6a };
static const uint8_t K_AUDIO_SR[16] = { 0xe7, 0xea, 0xae, 0x5f, 0x90, 0x02, 0x31, 0x4c, 0x9e, 0x8a, 0xc5, 0x34, 0xf6, 0x8d, 0x9d, 0xba };
static const uint8_t K_AUDIO_BITS[16] = { 0x7f, 0xb5, 0xde, 0xf2, 0xfa, 0x40, 0x64, 0x47, 0xaa, 0x33, 0xed, 0x4f, 0x2d, 0x1f, 0xf6, 0x69 };
static const uint8_t K_AUDIO_BPS[16] = { 0xc8, 0x75, 0xab, 0x1a, 0xef, 0xcf, 0x1c, 0x45, 0xab, 0x95, 0xac, 0x03, 0x4b, 0x8e, 0x17, 0x31 };
static const uint8_t K_ALL_IND[16] = { 0x39, 0x37, 0x17, 0xc9, 0x56, 0x5e, 0x1c, 0x46, 0xb7, 0x13, 0x46, 0xfb, 0x99, 0x5c, 0xb9, 0x5f };

static AEnt* a_find(Attrs* a, const uint8_t* k) { for (int i = 0; i < a->n; i++) if (guid_eq(a->e[i].k, k)) return &a->e[i]; return NULL; }
static AEnt* a_slot(Attrs* a, const uint8_t* k) {
    AEnt* e = a_find(a, k);
    if (e) return e;
    if (a->n >= 64) return NULL;
    e = &a->e[a->n++];
    memset(e, 0, sizeof *e);
    memcpy(e->k, k, 16);
    return e;
}
static void a_del(Attrs* a, const uint8_t* k) {
    for (int i = 0; i < a->n; i++) if (guid_eq(a->e[i].k, k)) { if (a->e[i].mem) g_free(a->e[i].mem); a->e[i] = a->e[--a->n]; return; }
}
static uint64_t rdkey(uint64_t p) { return p; }
static int kread(uint64_t p, uint8_t k[16]) { if (!guid_at(p)) return 0; memcpy(k, G2H(p), 16); return 1; }

static void dump_type(const char* what, Attrs* a) {
    if (!mf_dbg() || !a) return;
    uint8_t *maj = NULL, *sub = NULL; int i;
    for (i = 0; i < a->n; i++) {
        AEnt* e = &a->e[i];
        if (e->type == AT_GUID && guid_eq(e->k, K_MAJOR)) maj = e->g;
        if (e->type == AT_GUID && guid_eq(e->k, K_SUBTYPE)) sub = e->g;
    }
    char km[33] = "", ks[33] = "", kk[33];
    if (maj) hex16(maj, km);
    if (sub) hex16(sub, ks);
    host_log("[mf] %s: %d attrs major=%s sub=%s%s%s", what, a->n, km, ks,
             (maj && guid_eq(maj, G_VIDEO)) ? " (video)" : (maj && guid_eq(maj, G_AUDIO)) ? " (audio)" : "",
             (sub && guid_eq(sub, G_H264)) ? " H264" : (sub && guid_eq(sub, G_H265)) ? " H265" : (sub && guid_eq(sub, G_NV12)) ? " NV12" : "");
    for (i = 0; i < a->n; i++) {
        AEnt* e = &a->e[i]; hex16(e->k, kk);
        if (e->type == AT_U32) host_log("[mf]   key %s u32=%u (0x%x)", kk, e->u32, e->u32);
        else if (e->type == AT_U64) host_log("[mf]   key %s u64=%llu (0x%llx)", kk, (unsigned long long)e->u64, (unsigned long long)e->u64);
        else if (e->type == AT_DBL) host_log("[mf]   key %s dbl=%g", kk, e->d);
        else if (e->type == AT_GUID) { char kg[33]; hex16(e->g, kg); host_log("[mf]   key %s guid=%s", kk, kg); }
        else if (e->type == AT_BLOB) { char b[48] = ""; for (uint32_t j = 0; j < e->len && j < 16; j++) sprintf(b + j * 2, "%02x", LD8(e->mem + j)); host_log("[mf]   key %s blob=%u %s", kk, e->len, b); }
        else if (e->type == AT_STR) host_log("[mf]   key %s str=%u bytes", kk, e->len);
        else host_log("[mf]   key %s type=%d", kk, e->type);
    }
}

/* ---- COM kinds ---- */
static ComKind K_Attr = { "IMFAttributes", 33 };
static ComKind K_MT = { "IMFMediaType", 38 };
static ComKind K_Act = { "IMFActivate", 36 };
static ComKind K_Sample = { "IMFSample", 47 };
static ComKind K_Buf = { "IMFMediaBuffer", 8 };
static ComKind K_Buf2 = { "IMF2DBuffer", 10 };
static ComKind K_TF = { "IMFTransform", 26 };

typedef struct { Attrs a; uint32_t max, len; uint64_t mem; int locked; int w, h, stride; uint64_t owner; } Buf;
typedef struct { Attrs a; uint64_t bufs[8]; int nbuf; uint32_t flags; int64_t time, dur; } Sample;
typedef struct { Attrs a; int codec; } Act;
typedef struct { int codec; Attrs in, out, attr; uint64_t in_mt, out_mt, attr_obj, act; int dec; int got_in, got_out, flush, begin; uint64_t pending; int npending; int errors; int w, h; } Tf;

/* browser WebCodecs decoders (runtime/web/uew_host.js) */
#ifdef __EMSCRIPTEN__
int uew_mf_open(int codec, int w, int h, int stride);
void uew_mf_close(int id);
int uew_mf_set_extra(int id, const uint8_t* p, int n);
int uew_mf_audio_init(int id, int sr, int ch, const uint8_t* p, int n);
int uew_mf_decode(int id, const uint8_t* p, int n, int tsUs, int durUs);
int uew_mf_peek(int id, int* out);
int uew_mf_take(int id, uint8_t* dst, int stride, int* out);
#else
static int uew_mf_open(int codec, int w, int h, int stride) { (void)codec; (void)w; (void)h; (void)stride; return 0; }
static void uew_mf_close(int id) { (void)id; }
static int uew_mf_set_extra(int id, const uint8_t* p, int n) { (void)id; (void)p; (void)n; return 0; }
static int uew_mf_audio_init(int id, int sr, int ch, const uint8_t* p, int n) { (void)id; (void)sr; (void)ch; (void)p; (void)n; return 0; }
static int uew_mf_decode(int id, const uint8_t* p, int n, int tsUs, int durUs) { (void)id; (void)p; (void)n; (void)tsUs; (void)durUs; return -1; }
static int uew_mf_peek(int id, int* out) { (void)id; (void)out; return 0; }
static int uew_mf_take(int id, uint8_t* dst, int stride, int* out) { (void)id; (void)dst; (void)stride; (void)out; return 0; }
#endif

static uint64_t new_obj(ComKind* k, void* host, uint64_t extra) { return com_new(k, host, extra); }
static uint64_t tf_new_mt(Attrs* a, uint64_t* out);

static void mf_qi(CPU* c)
{
    ComKind* k = com_kind(THIS);
    uint64_t iid = A2, out = A3;
    static int said;
    if (mf_dbg() && said < 80) {
        char s[33]; hex16(G2H(iid), s);
        host_log("[mf] QI %s -> %s", k ? k->name : "?", s); said++;
    }
    if (out) STP(out, 0);
    if (iid_eq(iid, G_UNK) || (k == &K_MT) || (k == &K_Attr) || (k == &K_Act) || (k == &K_TF) || (k == &K_Sample)) {
        ST32(THIS + 8, LD32(THIS + 8) + 1);
        if (out) STP(out, THIS);
        RET(0);
        return;
    }
    if (k == &K_Buf) {
        /* IMF2DBuffer has its own vtable: hand out a small view that shares the buffer host state */
        static const uint8_t IID_2D[16] = { 0xf9, 0xd5, 0xc9, 0x7d, 0xd9, 0x9e, 0xec, 0x44, 0x9b, 0xbf, 0x06, 0x00, 0xbb, 0x58, 0x9f, 0xbb };
        if (iid_eq(iid, IID_2D)) {
            Buf* b = com_host(THIS);
            uint64_t v = new_obj(&K_Buf2, b, 0);
            if (b) b->owner = THIS;
            ST32(THIS + 8, LD32(THIS + 8) + 1);   /* the view holds one reference on the buffer */
            if (out) STP(out, v);
            RET(0);
            return;
        }
    }
    if (k == &K_Buf2) {
        static const uint8_t IID_2D[16] = { 0xf9, 0xd5, 0xc9, 0x7d, 0xd9, 0x9e, 0xec, 0x44, 0x9b, 0xbf, 0x06, 0x00, 0xbb, 0x58, 0x9f, 0xbb };
        if (iid_eq(iid, IID_2D) || iid_eq(iid, G_UNK)) {
            ST32(THIS + 8, LD32(THIS + 8) + 1);
            if (out) STP(out, THIS);
            RET(0);
            return;
        }
    }
    if (out) STP(out, THIS);
    RET(0x80004002);
}
static void mf_addref(CPU* c) { uint32_t n = (uint32_t)LD32(THIS + 8) + 1; ST32(THIS + 8, n); RET(n); }
static void mf_release(CPU* c)
{
    uint32_t n = (uint32_t)LD32(THIS + 8);
    if (mf_dbg()) {
        ComKind* k0 = com_kind(THIS);
        if (k0 == &K_Sample || k0 == &K_Buf || k0 == &K_Buf2) {
            int nb = 0; uint64_t b0 = 0, b1 = 0; uint32_t r0 = 0, r1 = 0;
            if (k0 == &K_Sample) { Sample* ss = com_host(THIS); if (ss) { nb = ss->nbuf; if (nb > 0) { b0 = ss->bufs[0]; r0 = b0 ? LD32(b0 + 8) : 0; } if (nb > 1) { b1 = ss->bufs[1]; r1 = b1 ? LD32(b1 + 8) : 0; } } }
            host_log("[mfrel] %s this=%llx ref=%u nbuf=%d b0=%llx r0=%u b1=%llx r1=%u thread=%u", k0->name, (unsigned long long)THIS, n, nb, (unsigned long long)b0, r0, (unsigned long long)b1, r1, sched_current_id());
        }
    }
    if (!n) { RET(0); return; }
    n--;
    ST32(THIS + 8, n);
    if (!n) {
        ComKind* k = com_kind(THIS);
        if (k == &K_MT || k == &K_Attr || k == &K_Act) {
            Attrs* a = com_host(THIS);
            if (a) { for (int i = 0; i < a->n; i++) if (a->e[i].mem) g_free(a->e[i].mem); free(a); }
            com_free(THIS);
        } else if (k == &K_Sample) {
            Sample* s = com_host(THIS);
            if (s) {
                for (int i = 0; i < s->nbuf; i++) if (s->bufs[i]) { /* buffers are refcounted separately; release through the guest */
                    uint64_t o = s->bufs[i]; uint64_t vt = LD64(o); (void)vt;
                    if (LD32(o + 8) > 1) ST32(o + 8, LD32(o + 8) - 1); else { Buf* b = com_host(o); if (b) { if (b->mem) g_free(b->mem); free(b); } com_free(o); }
                }
                free(s);
            }
            com_free(THIS);
        } else if (k == &K_TF) {
            Tf* t = com_host(THIS);
            if (t) {
                uint64_t mgr = 0;
                if (t->dec) { uew_mf_close(t->dec); }
                /* types hold their objects in the guest; let them go */
                if (t->in_mt) { uint64_t o = t->in_mt; if (o && LD32(o + 8) > 1) ST32(o + 8, LD32(o + 8) - 1); }
                if (t->out_mt) { uint64_t o = t->out_mt; if (o && LD32(o + 8) > 1) ST32(o + 8, LD32(o + 8) - 1); }
                if (t->attr_obj) { uint64_t o = t->attr_obj; if (o && LD32(o + 8) > 1) ST32(o + 8, LD32(o + 8) - 1); }
                (void)mgr; free(t);
            }
            com_free(THIS);
        } else if (k == &K_Buf || k == &K_Buf2) {
            if (k == &K_Buf) { Buf* b = com_host(THIS); if (b) { if (b->mem) g_free(b->mem); free(b); } com_free(THIS); }
            else com_free(THIS);
        } else com_free(THIS);
    }
    RET(n);
}

/* ---- IMFAttributes slots (same numbers on Attribute, MediaType, Activate, Sample) ---- */
static void at_get_type(CPU* c) { Attrs* a = com_host(THIS); uint8_t k[16]; if (!a || !kread(A2, k) || !A2) { if (A3) ST32(A3, 0); RET(0x80070057); return; } AEnt* e = a_find(a, k); if (A3) ST32(A3, e ? (uint32_t)e->type : 0); RET(e ? 0 : 0x80070002); }
static void at_get_u32(CPU* c) { Attrs* a = com_host(THIS); uint8_t k[16]; if (!a || !kread(A2, k)) { RET(0x80070057); return; } AEnt* e = a_find(a, k); if (!e || e->type != AT_U32) { if (A3) ST32(A3, 0); RET(0x80070002); return; } if (A3) ST32(A3, e->u32); RET(0); }
static void at_get_u64(CPU* c) { Attrs* a = com_host(THIS); uint8_t k[16]; if (!a || !kread(A2, k)) { RET(0x80070057); return; } AEnt* e = a_find(a, k); if (!e || e->type != AT_U64) { if (A3) ST64(A3, 0); RET(0x80070002); return; } if (A3) ST64(A3, e->u64); RET(0); }
static void at_get_dbl(CPU* c) { Attrs* a = com_host(THIS); uint8_t k[16]; if (!a || !kread(A2, k)) { RET(0x80070057); return; } AEnt* e = a_find(a, k); if (!e || e->type != AT_DBL) { if (A3) ST64(A3, 0); RET(0x80070002); return; } if (A3) { double d = e->d; memcpy(G2H(A3), &d, 8); } RET(0); }
static void at_get_guid(CPU* c) { Attrs* a = com_host(THIS); uint8_t k[16]; if (!a || !kread(A2, k)) { RET(0x80070057); return; } AEnt* e = a_find(a, k); if (!e || e->type != AT_GUID) { if (A3) memset(G2H(A3), 0, 16); RET(0x80070002); return; } if (A3) memcpy(G2H(A3), e->g, 16); RET(0); }
static void at_get_strlen(CPU* c) { Attrs* a = com_host(THIS); uint8_t k[16]; if (!a || !kread(A2, k)) { RET(0x80070057); return; } AEnt* e = a_find(a, k); if (!e || e->type != AT_STR) { if (A3) ST32(A3, 0); RET(0x80070002); return; } if (A3) ST32(A3, e->len / 2); RET(0); }
static void at_get_str(CPU* c) { Attrs* a = com_host(THIS); uint8_t k[16]; if (!a || !kread(A2, k)) { RET(0x80070057); return; } AEnt* e = a_find(a, k); uint32_t cch = (uint32_t)A3; if (!e || e->type != AT_STR) RET(0x80070002); else if (A4 && cch) { uint32_t n = e->len < cch * 2 ? e->len : cch * 2; memcpy(G2H(A4), G2H(e->mem), n); } RET(0); }
static void at_get_allocstr(CPU* c) { Attrs* a = com_host(THIS); uint8_t k[16]; if (!a || !kread(A2, k)) { RET(0x80070057); return; } AEnt* e = a_find(a, k); if (!e || e->type != AT_STR) RET(0x80070002); else { uint64_t p = g_alloc(e->len + 2); memcpy(G2H(p), G2H(e->mem), e->len); ST16(p + e->len, 0); if (A3) STP(A3, p); if (A4) ST32(A4, e->len / 2); RET(0); } }
static void at_get_blobsize(CPU* c) { Attrs* a = com_host(THIS); uint8_t k[16]; if (!a || !kread(A2, k)) { RET(0x80070057); return; } AEnt* e = a_find(a, k); if (!e || e->type != AT_BLOB) { if (A3) ST32(A3, 0); RET(0x80070002); return; } if (A3) ST32(A3, e->len); RET(0); }
static void at_get_blob(CPU* c) { Attrs* a = com_host(THIS); uint8_t k[16]; if (!a || !kread(A2, k)) { RET(0x80070057); return; } AEnt* e = a_find(a, k); if (!e || e->type != AT_BLOB) RET(0x80070002); else { if (A4) memcpy(G2H(A4), G2H(e->mem), e->len < (uint32_t)A3 ? e->len : (uint32_t)A3); if (ARG(5)) ST32(ARG(5), e->len); RET(0); } }
static void at_get_allocblob(CPU* c) { Attrs* a = com_host(THIS); uint8_t k[16]; if (!a || !kread(A2, k)) { RET(0x80070057); return; } AEnt* e = a_find(a, k); if (!e || e->type != AT_BLOB) RET(0x80070002); else { uint64_t p = g_alloc(e->len ? e->len : 1); memcpy(G2H(p), G2H(e->mem), e->len); if (A3) ST64(A3, p); if (A4) ST32(A4, e->len); RET(0); } }
static void at_get_unk(CPU* c) { Attrs* a = com_host(THIS); uint8_t k[16]; if (!a || !kread(A2, k)) { RET(0x80070057); return; } AEnt* e = a_find(a, k); if (!e || e->type != AT_UNK || !e->u64) { if (A3) ST64(A3, 0); RET(0x80070002); return; } if (A3) ST64(A3, e->u64); RET(0); }
static void at_set_u32(CPU* c) { Attrs* a = com_host(THIS); uint8_t k[16]; if (!a || !kread(A2, k)) RET(0x80070057); else { AEnt* e = a_slot(a, k); if (!e) RET(0x8007000E); else { if (e->mem) { g_free(e->mem); e->mem = 0; } e->type = AT_U32; e->u32 = (uint32_t)A3; RET(0); } } }
static void at_set_u64(CPU* c) { Attrs* a = com_host(THIS); uint8_t k[16]; if (!a || !kread(A2, k)) RET(0x80070057); else { AEnt* e = a_slot(a, k); if (!e) RET(0x8007000E); else { if (e->mem) { g_free(e->mem); e->mem = 0; } e->type = AT_U64; e->u64 = A3; RET(0); } } }
static void at_set_dbl(CPU* c) { Attrs* a = com_host(THIS); uint8_t k[16]; if (!a || !kread(A2, k)) RET(0x80070057); else { AEnt* e = a_slot(a, k); if (!e) RET(0x8007000E); else { if (e->mem) { g_free(e->mem); e->mem = 0; } e->type = AT_DBL; memcpy(&e->d, &A3, 8); RET(0); } } }
static void at_set_guid(CPU* c) { Attrs* a = com_host(THIS); uint8_t k[16]; if (!a || !kread(A2, k) || !guid_at(A3)) RET(0x80070057); else { AEnt* e = a_slot(a, k); if (!e) RET(0x8007000E); else { if (e->mem) { g_free(e->mem); e->mem = 0; } e->type = AT_GUID; memcpy(e->g, G2H(A3), 16); RET(0); } } }
static void at_set_str(CPU* c) { Attrs* a = com_host(THIS); uint8_t k[16]; if (!a || !kread(A2, k) || !A3) RET(0x80070057); else { uint32_t n = 0; const uint8_t* p = G2H(A3); while (p[2 * n] || p[2 * n + 1]) n++; uint32_t len = (n + 1) * 2; AEnt* e = a_slot(a, k); if (!e) RET(0x8007000E); else { if (e->mem) g_free(e->mem); e->mem = g_alloc(len); memcpy(G2H(e->mem), p, len); e->len = len; e->type = AT_STR; RET(0); } } }
static void at_set_blob(CPU* c) { Attrs* a = com_host(THIS); uint8_t k[16]; if (!a || !kread(A2, k)) RET(0x80070057); else { uint32_t len = (uint32_t)A4; AEnt* e = a_slot(a, k); if (!e) RET(0x8007000E); else { if (e->mem) g_free(e->mem); e->mem = g_alloc(len ? len : 1); if (len && A3) memcpy(G2H(e->mem), G2H(A3), len); e->len = len; e->type = AT_BLOB; RET(0); } } }
static void at_set_unk(CPU* c) { Attrs* a = com_host(THIS); uint8_t k[16]; if (!a || !kread(A2, k)) RET(0x80070057); else { AEnt* e = a_slot(a, k); if (!e) RET(0x8007000E); else { if (e->mem) { g_free(e->mem); e->mem = 0; } e->type = AT_UNK; e->u64 = A3; RET(0); } } }
static void at_del(CPU* c) { Attrs* a = com_host(THIS); uint8_t k[16]; if (a && kread(A2, k)) a_del(a, k); RET(0); }
static void at_delall(CPU* c) { Attrs* a = com_host(THIS); if (a) { for (int i = 0; i < a->n; i++) if (a->e[i].mem) g_free(a->e[i].mem); a->n = 0; } RET(0); }
static void at_count(CPU* c) { Attrs* a = com_host(THIS); if (A2) ST32(A2, a ? a->n : 0); RET(0); }
static void at_get_index(CPU* c) { Attrs* a = com_host(THIS); uint32_t i = (uint32_t)A2; if (a && i < (uint32_t)a->n) { if (A3) memcpy(G2H(A3), a->e[i].k, 16); if (A4) ST32(A4, a->e[i].type); RET(0); } else RET(0x80070057); }
static void at_ok(CPU* c) { RET(0); }
static void at_fail(CPU* c) { RET(0x80004001); }

static void attr_slots(ComKind* k)
{
    com_iunknown(k);
    k->slots[0] = mf_qi; k->slots[1] = mf_addref; k->slots[2] = mf_release;
    k->slots[3] = at_fail;     /* GetItem (PROPVARIANT) */
    k->slots[4] = at_get_type; k->slots[5] = at_fail; k->slots[6] = at_fail;
    k->slots[7] = at_get_u32;  k->slots[8] = at_get_u64; k->slots[9] = at_get_dbl; k->slots[10] = at_get_guid;
    k->slots[11] = at_get_strlen; k->slots[12] = at_get_str; k->slots[13] = at_get_allocstr;
    k->slots[14] = at_get_blobsize; k->slots[15] = at_get_blob; k->slots[16] = at_get_allocblob; k->slots[17] = at_get_unk;
    k->slots[18] = at_fail;    /* SetItem */
    k->slots[19] = at_del; k->slots[20] = at_delall;
    k->slots[21] = at_set_u32; k->slots[22] = at_set_u64; k->slots[23] = at_set_dbl; k->slots[24] = at_set_guid;
    k->slots[25] = at_set_str; k->slots[26] = at_set_blob; k->slots[27] = at_set_unk;
    k->slots[28] = at_ok; k->slots[29] = at_ok;
    k->slots[30] = at_count; k->slots[31] = at_get_index; k->slots[32] = at_fail;
}

static uint64_t new_attrs_obj(ComKind* k, Attrs* src)
{
    Attrs* a = calloc(1, sizeof *a);
    if (src) {
        for (int i = 0; i < src->n && i < 64; i++) {
            a->e[a->n] = src->e[i];
            if (a->e[a->n].mem) {
                uint64_t m = g_alloc(a->e[a->n].len ? a->e[a->n].len : 1);
                memcpy(G2H(m), G2H(a->e[a->n].mem), a->e[a->n].len);
                a->e[a->n].mem = m;
            }
            a->n++;
        }
    }
    return new_obj(k, a, 0);
}

/* ---- MediaType (slots 33..37) ---- */
static void mt_get_major(CPU* c) { Attrs* a = com_host(THIS); uint8_t k[16]; AEnt* e = NULL; if (a && kread(A2, k)) e = a_find(a, k); if (e && e->type == AT_GUID && A3) memcpy(G2H(A3), e->g, 16); RET(0x80070057); }
static void mt_get_major_ok(CPU* c)
{
    Attrs* a = com_host(THIS); AEnt* e = a ? a_find(a, K_MAJOR) : NULL;
    if (e && e->type == AT_GUID && e->g) { if (A2) memcpy(G2H(A2), e->g, 16); RET(0); }
    if (A2) memset(G2H(A2), 0, 16);
    RET(0x80070057);
}
static void mt_is_compressed(CPU* c) { if (A2) ST32(A2, 1); RET(0); }
static void mt_is_equal(CPU* c) { if (A3) ST32(A3, 0); RET(0); }
static void mt_get_rep(CPU* c) { if (A3) ST64(A3, 0); if (A4) ST32(A4, 0); RET(0x80004001); }

/* ---- Activate (slot 33..35) ---- */
static uint64_t tf_new(int codec);
static void act_activate(CPU* c)
{
    Act* a = com_host(THIS);
    int codec = a ? a->codec : 0;
    if (mf_dbg()) { char s[33]; hex16(G2H(A2), s); host_log("[mf] ActivateObject riid=%s codec=%d", s, codec); }
    uint64_t tf = tf_new(codec);
    if (A3) ST64(A3, tf);
    RET(0);
}
static void act_shutdown(CPU* c) { RET(0); }
static void act_detach(CPU* c) { RET(0); }

/* ---- Sample (slots 33..46) ---- */
static void sa_get_flags(CPU* c) { Sample* s = com_host(THIS); if (A2) ST32(A2, s ? s->flags : 0); RET(0); }
static void sa_set_flags(CPU* c) { Sample* s = com_host(THIS); if (s) s->flags = (uint32_t)A2; RET(0); }
static void sa_get_time(CPU* c) { Sample* s = com_host(THIS); if (A2) ST64(A2, s ? (uint64_t)s->time : 0); RET(0); }
static void sa_set_time(CPU* c) { Sample* s = com_host(THIS); if (s) s->time = (int64_t)A2; RET(0); }
static void sa_get_dur(CPU* c) { Sample* s = com_host(THIS); if (A2) ST64(A2, s ? (uint64_t)s->dur : 0); RET(0); }
static void sa_set_dur(CPU* c) { Sample* s = com_host(THIS); if (s) s->dur = (int64_t)A2; RET(0); }
static void sa_bufcount(CPU* c) { Sample* s = com_host(THIS); if (A2) ST32(A2, s ? (uint32_t)s->nbuf : 0); RET(0); }
static void sa_get_buf(CPU* c)
{
    Sample* s = com_host(THIS); uint32_t i = (uint32_t)A2;
    if (s && i < (uint32_t)s->nbuf) { uint64_t o = s->bufs[i]; if (o) ST32(o + 8, LD32(o + 8) + 1); if (A3) ST64(A3, o); RET(0); } else { if (A3) ST64(A3, 0); RET(0x80070057); }
}
static void sa_add_buf(CPU* c)
{
    Sample* s = com_host(THIS);
    if (!s) RET(0x80004003);
    if (s->nbuf >= 8) RET(0x8007000E);
    s->bufs[s->nbuf++] = A2;
    if (A2) ST32(A2 + 8, LD32(A2 + 8) + 1);
    if (mf_dbg()) host_log("[mf] Sample(%llx).AddBuffer(%llx) nbuf=%d bufref=%u thread=%u", (unsigned long long)THIS, (unsigned long long)A2, s->nbuf, A2 ? (unsigned)LD32(A2 + 8) : 0, sched_current_id());
    RET(0);
}
static void sa_remove_all(CPU* c) { Sample* s = com_host(THIS); if (s) s->nbuf = 0; RET(0); }
static void sa_total_len(CPU* c)
{
    Sample* s = com_host(THIS); uint32_t n = 0;
    if (s) for (int i = 0; i < s->nbuf; i++) { Buf* b = com_host(s->bufs[i]); if (b) n += b->len; }
    if (A2) ST32(A2, n); RET(0);
}
static void sa_conv_contig(CPU* c)
{
    Sample* s = com_host(THIS); uint32_t n = 0;
    if (s) for (int i = 0; i < s->nbuf; i++) { Buf* b = com_host(s->bufs[i]); if (b) n += b->len; }
    Buf* o = calloc(1, sizeof *o); o->max = n; o->len = n; o->mem = g_alloc(n ? n : 1); uint32_t off = 0;
    if (s) for (int i = 0; i < s->nbuf; i++) { Buf* b = com_host(s->bufs[i]); if (b) { memcpy(G2H(o->mem + off), G2H(b->mem), b->len); off += b->len; } }
    uint64_t ob = new_obj(&K_Buf, o, 0);
    if (A2) ST64(A2, ob);
    RET(0);
}
static void sa_copy_buf(CPU* c) { RET(0x80004001); }

/* ---- Media buffer ---- */
static void buf_lock(CPU* c) { Buf* b = com_host(THIS); if (A2) ST64(A2, b ? b->mem : 0); if (b) b->locked = 1; RET(0); }
static void buf_unlock(CPU* c) { Buf* b = com_host(THIS); if (b) b->locked = 0; RET(0); }
static void buf_get_len(CPU* c) { Buf* b = com_host(THIS); if (A2) ST32(A2, b ? b->len : 0); RET(0); }
static void buf_set_len(CPU* c) { Buf* b = com_host(THIS); if (b) b->len = (uint32_t)A2 <= b->max ? (uint32_t)A2 : b->max; RET(0); }
static void buf_get_max(CPU* c) { Buf* b = com_host(THIS); if (A2) ST32(A2, b ? b->max : 0); RET(0); }
static void buf2_lock(CPU* c) { Buf* b = com_host(THIS); if (A2) ST64(A2, b ? b->mem + (b->stride >= 0 ? 0 : (b->h - 1) * (uint64_t)(b->stride < 0 ? -b->stride : b->stride) * 2) : 0); if (A3) ST32(A3, b ? (uint32_t)b->stride : 0); RET(0); }
static void buf2_unlock(CPU* c) { RET(0); }
static void buf2_pitch(CPU* c) { Buf* b = com_host(THIS); if (A2) ST64(A2, b ? b->mem : 0); if (A3) ST32(A3, b ? (uint32_t)b->stride : 0); RET(0); }
static void buf2_iscontig(CPU* c) { if (A2) ST32(A2, 1); RET(0); }
static void buf2_contiglen(CPU* c) { Buf* b = com_host(THIS); if (A2) ST32(A2, b ? b->max : 0); RET(0); }
static void buf2_copyto(CPU* c) { Buf* b = com_host(THIS); if (!b || !A2 || (uint32_t)A3 < b->max) RET(0x80070057); memcpy(G2H(A2), G2H(b->mem), b->max); RET(0); }
static void buf2_copyfrom(CPU* c) { Buf* b = com_host(THIS); if (!b || !A2) RET(0x80070057); memcpy(G2H(b->mem), G2H(A2), b->max); RET(0); }
static void buf2_addref(CPU* c) { uint32_t n = (uint32_t)LD32(THIS + 8) + 1; ST32(THIS + 8, n); RET(n); }
static void buf2_release(CPU* c)
{
    uint32_t n = (uint32_t)LD32(THIS + 8);
    if (!n) { RET(0); return; }
    n--; ST32(THIS + 8, n);
    if (!n) {
        Buf* b = com_host(THIS);
        uint64_t owner = b ? b->owner : 0;
        if (owner) {
            uint32_t on = (uint32_t)LD32(owner + 8);
            if (on) { on--; ST32(owner + 8, on); }
            if (!on) { if (b) { if (b->mem) g_free(b->mem); free(b); } com_free(owner); }
        }
        com_free(THIS);
    }
    RET(n);
}

/* ---- Transform ---- */
static uint64_t tf_new(int codec);
static uint64_t mk_type_from(Attrs* a) { return new_attrs_obj(&K_MT, a); }

static void tf_stream_limits(CPU* c) { if (A2) ST32(A2, 1); if (A3) ST32(A3, 1); if (A4) ST32(A4, 1); if (ARG(5)) ST32(ARG(5), 1); RET(0); }
static void tf_stream_count(CPU* c) { if (A2) ST32(A2, 1); if (A3) ST32(A3, 1); RET(0); }
static void tf_stream_ids(CPU* c) { RET(0x80004001); }
static void tf_in_info(CPU* c) { if (A3) memset(G2H(A3), 0, 24); RET(0); }
static void tf_out_info(CPU* c)
{
    Tf* t = com_host(THIS);
    uint32_t sz;
    if (t && t->codec == 2) {
        sz = 16384; /* PCM output scratch: enough for one AAC frame (up to 2048 samples x 2ch x 2 bytes) */
        if (A3) { memset(G2H(A3), 0, 12); ST32(A3, 0); ST32(A3 + 4, sz); ST32(A3 + 8, 16); }
        if (mf_dbg()) host_log("[mf] GetOutputStreamInfo(audio) obj=%llx id=%u -> cbSize=%u", (unsigned long long)THIS, (unsigned)A2, sz);
        HRET(0);
    }
    uint32_t w = t && t->w ? (uint32_t)t->w : 1280, h = t && t->h ? (uint32_t)t->h : 720;
    sz = w * h + (w * h) / 2; /* NV12 at pitch = width */
    if (A3) { memset(G2H(A3), 0, 12); ST32(A3, 0); ST32(A3 + 4, sz); ST32(A3 + 8, 16); }
    if (mf_dbg()) host_log("[mf] GetOutputStreamInfo obj=%llx codec=%d id=%u -> cbSize=%u (%ux%u)", (unsigned long long)THIS, t ? t->codec : -1, (unsigned)A2, sz, w, h);
    RET(0);
}
static void tf_get_attr(CPU* c)
{
    Tf* t = com_host(THIS);
    if (!t) HRET(0x80004003);
    if (!t->attr_obj) t->attr_obj = new_attrs_obj(&K_Attr, NULL);
    if (A2) { if (t->attr_obj) ST32(t->attr_obj + 8, LD32(t->attr_obj + 8) + 1); ST64(A2, t->attr_obj); }
    RET(0);
}
static void tf_get_in_attr(CPU* c) { RET(0x80004001); }
static void tf_get_out_attr(CPU* c) { RET(0x80004001); }
static void tf_get_avail_in(CPU* c)
{
    Tf* t = com_host(THIS); uint32_t idx = (uint32_t)A3;
    if (!t || idx > 0) { if (A4) ST64(A4, 0); RET(0x80004001); return; }
    Attrs a; memset(&a, 0, sizeof a);
    AEnt* e = &a.e[a.n++]; memcpy(e->k, K_MAJOR, 16); e->type = AT_GUID; memcpy(e->g, t->codec == 2 ? G_AUDIO : G_VIDEO, 16);
    const uint8_t* sub = t->codec == 0 ? G_H264 : t->codec == 1 ? G_H265 : NULL;
    if (sub) { e = &a.e[a.n++]; memcpy(e->k, K_SUBTYPE, 16); e->type = AT_GUID; memcpy(e->g, sub, 16); }
    uint64_t o = mk_type_from(&a);
    if (A4) ST64(A4, o);
    RET(0);
}
static void tf_get_avail_out(CPU* c)
{
    Tf* t = com_host(THIS); uint32_t idx = (uint32_t)A3;
    if (!t || idx > 0) { if (A4) ST64(A4, 0); RET(0x80004001); return; }
    Attrs a; memset(&a, 0, sizeof a);
    AEnt* e = &a.e[a.n++]; memcpy(e->k, K_MAJOR, 16); e->type = AT_GUID; memcpy(e->g, t->codec == 2 ? G_AUDIO : G_VIDEO, 16);
    if (t->codec == 2) {
        AEnt* sr = a_find(&t->in, K_AUDIO_SR), *ch = a_find(&t->in, K_AUDIO_CH);
        uint32_t rate = (sr && sr->type == AT_U32 && sr->u32) ? sr->u32 : 48000;
        uint32_t nch = (ch && ch->type == AT_U32 && ch->u32) ? ch->u32 : 2;
        e = &a.e[a.n++]; memcpy(e->k, K_SUBTYPE, 16); e->type = AT_GUID; memcpy(e->g, G_PCM, 16);
        e = &a.e[a.n++]; memcpy(e->k, K_AUDIO_CH, 16); e->type = AT_U32; e->u32 = nch;
        e = &a.e[a.n++]; memcpy(e->k, K_AUDIO_SR, 16); e->type = AT_U32; e->u32 = rate;
        e = &a.e[a.n++]; memcpy(e->k, K_AUDIO_BITS, 16); e->type = AT_U32; e->u32 = 16;
        e = &a.e[a.n++]; memcpy(e->k, K_AUDIO_BPS, 16); e->type = AT_U32; e->u32 = rate * nch * 2;
        e = &a.e[a.n++]; memcpy(e->k, K_ALL_IND, 16); e->type = AT_U32; e->u32 = 1;
    } else {
        e = &a.e[a.n++]; memcpy(e->k, K_SUBTYPE, 16); e->type = AT_GUID; memcpy(e->g, G_NV12, 16);
        if (t->w && t->h) { e = &a.e[a.n++]; memcpy(e->k, K_FRAMESIZE, 16); e->type = AT_U64; e->u64 = ((uint64_t)(uint32_t)t->w << 32) | (uint32_t)t->h; }
    }
    uint64_t o = mk_type_from(&a);
    if (A4) ST64(A4, o);
    RET(0);
}
static void tf_set_in(CPU* c)
{
    Tf* t = com_host(THIS); uint64_t mt = A3;
    if (!t) HRET(0x80004003);
    if (!mt) {
        t->in.n = 0;
        if (t->in_mt) { uint64_t o = t->in_mt; if (LD32(o + 8) > 1) ST32(o + 8, LD32(o + 8) - 1); t->in_mt = 0; }
        if (mf_dbg()) host_log("[mf] SetInputType(NULL) cleared");
        HRET(0);
    }
    Attrs* src = com_host(mt);
    if (src) { t->in = *src; }
    dump_type("SetInputType", &t->in);
    if (mf_dbg()) { AEnt* ud = a_find(&t->in, K_USERDATA); if (ud && ud->type == AT_BLOB) { char hx[2 * 96 + 1] = ""; int n = (int)ud->len < 96 ? (int)ud->len : 96; for (int i = 0; i < n; i++) sprintf(hx + 2 * i, "%02x", LD8(ud->mem + i)); host_log("[mf] SetInputType userdata len=%u: %s", ud->len, hx); } }
    if (t->in_mt && t->in_mt != mt) { uint64_t o = t->in_mt; if (LD32(o + 8) > 1) ST32(o + 8, LD32(o + 8) - 1); }
    t->in_mt = mt; ST32(mt + 8, LD32(mt + 8) + 1);
    if (!t->dec) {
        int k = t->codec;
        int w = 0, h = 0;
        t->dec = uew_mf_open(k, 0, 0, 0);
        if (t->dec) {
            AEnt* ud = a_find(&t->in, K_USERDATA);
            if (!ud || ud->type != AT_BLOB) ud = a_find(&t->in, K_SEQHDR);
            if (ud && ud->type == AT_BLOB && ud->len) {
                int r = uew_mf_set_extra(t->dec, (const uint8_t*)G2H(ud->mem), (int)ud->len);
                w = (r >> 16) & 0xffff; h = r & 0xffff;
            }
            if (k == 2) {
                AEnt* sr = a_find(&t->in, K_AUDIO_SR), *ch = a_find(&t->in, K_AUDIO_CH);
                int rate = (sr && sr->type == AT_U32 && sr->u32) ? (int)sr->u32 : 48000;
                int nch = (ch && ch->type == AT_U32 && ch->u32) ? (int)ch->u32 : 2;
                uew_mf_audio_init(t->dec, rate, nch, ud && ud->type == AT_BLOB && ud->len ? (const uint8_t*)G2H(ud->mem) : NULL, ud && ud->type == AT_BLOB ? (int)ud->len : 0);
            }
            t->w = w; t->h = h;
            if (mf_dbg()) host_log("[mf] opened browser decoder id=%d codec=%d %dx%d (userdata=%d)", t->dec, k, w, h, ud ? (int)ud->len : 0);
        }
    }
    RET(0);
}
static void tf_set_out(CPU* c)
{
    Tf* t = com_host(THIS); uint64_t mt = A3;
    if (!t) HRET(0x80004003);
    if (!mt) {
        t->out.n = 0;
        if (t->out_mt) { uint64_t o = t->out_mt; if (LD32(o + 8) > 1) ST32(o + 8, LD32(o + 8) - 1); t->out_mt = 0; }
        if (mf_dbg()) host_log("[mf] SetOutputType(NULL) cleared");
        HRET(0);
    }
    Attrs* src = com_host(mt);
    if (src) t->out = *src;
    if (src && t->codec != 2 && t->w && t->h) {
        uint64_t fs = ((uint64_t)(uint32_t)t->w << 32) | (uint32_t)t->h;
        AEnt* se = a_find(src, K_FRAMESIZE);
        if (!se) se = a_slot(src, K_FRAMESIZE);
        if (se) { if (se->mem) { g_free(se->mem); se->mem = 0; } se->type = AT_U64; se->u64 = fs; }
        AEnt* te = a_find(&t->out, K_FRAMESIZE);
        if (te) { if (te->mem) { te->mem = 0; } te->type = AT_U64; te->u64 = fs; }
    }
    dump_type("SetOutputType", &t->out);
    if (t->out_mt && t->out_mt != mt) { uint64_t o = t->out_mt; if (LD32(o + 8) > 1) ST32(o + 8, LD32(o + 8) - 1); }
    t->out_mt = mt; ST32(mt + 8, LD32(mt + 8) + 1);
    RET(0);
}
static void tf_get_in_cur(CPU* c)
{
    Tf* t = com_host(THIS);
    if (!t || !t->in_mt) { if (A3) ST64(A3, 0); RET(0x80004001); return; }
    ST32(t->in_mt + 8, LD32(t->in_mt + 8) + 1);
    if (A3) ST64(A3, t->in_mt);
    RET(0);
}
static void tf_get_out_cur(CPU* c)
{
    Tf* t = com_host(THIS);
    if (!t || !t->out_mt) { if (A3) ST64(A3, 0); RET(0x80004001); return; }
    ST32(t->out_mt + 8, LD32(t->out_mt + 8) + 1);
    if (A3) ST64(A3, t->out_mt);
    RET(0);
}
static void tf_in_status(CPU* c) { if (A3) ST32(A3, 1); RET(0); }
static void tf_out_status(CPU* c) { if (A2) ST32(A2, 0); RET(0); }
static void tf_set_bounds(CPU* c) { RET(0); }
static void tf_proc_event(CPU* c) { RET(0); }
static void tf_proc_message(CPU* c)
{
    Tf* t = com_host(THIS);
    if (mf_dbg()) host_log("[mf] ProcessMessage msg=0x%x param=0x%llx", (unsigned)A2, (unsigned long long)A3);
    if (t) {
        if ((uint32_t)A2 == 0x10000000) t->begin = 1;                 /* NOTIFY_BEGIN_STREAMING */
        else if ((uint32_t)A2 == 0x10000001) t->begin = 0;            /* NOTIFY_END_STREAMING */
        else if ((uint32_t)A2 == 0x10000002) { }                      /* NOTIFY_START_OF_STREAM */
        else if ((uint32_t)A2 == 0x10000003) { }                      /* NOTIFY_END_OF_STREAM */
        else if ((uint32_t)A2 == 0x00000000) t->flush = 1;            /* COMMAND_FLUSH */
        else if ((uint32_t)A2 == 0x00000001) { }                      /* COMMAND_DRAIN */
    }
    RET(0);
}
static void tf_proc_input(CPU* c)
{
    Tf* t = com_host(THIS); uint64_t samp = A3;
    if (!t || !samp) HRET(0x80070057);
    if (mf_dbg()) {
        Sample* s = com_host(samp);
        uint32_t len = 0; uint64_t first = 0, firstbuf = 0; if (s) for (int i = 0; i < s->nbuf; i++) { Buf* b = com_host(s->bufs[i]); if (b) { len += b->len; if (!first) { first = b->mem; firstbuf = s->bufs[i]; } } }
        host_log("[mf] ProcessInput id=%u sample=%llx bufs=%d len=%u flags=%x time=%lld dur=%lld firstbuf=%llx max=%u blen=%u", (unsigned)A2, (unsigned long long)samp, s ? s->nbuf : 0, len, (unsigned)A4, s ? (long long)s->time : 0LL, s ? (long long)s->dur : 0LL, (unsigned long long)firstbuf, firstbuf ? ((Buf*)com_host(firstbuf))->max : 0, firstbuf ? ((Buf*)com_host(firstbuf))->len : 0);
        static int nin; if (nin++ < 3 && first) { char hx[2 * 64 + 1] = ""; int n = len < 64 ? (int)len : 64; for (int i = 0; i < n; i++) sprintf(hx + 2 * i, "%02x", LD8(first + i)); host_log("[mf]   data: %s", hx); }
    }
    t->pending = samp; ST32(samp + 8, LD32(samp + 8) + 1); t->npending = 1; t->got_in++;
    if (t->dec) {
        Sample* s2 = com_host(samp);
        if (s2 && s2->nbuf > 0) {
            Buf* b = com_host(s2->bufs[0]);
            if (b && b->len) {
                int tsUs = (int)(s2->time / 10), durUs = (int)(s2->dur / 10);
                int r = uew_mf_decode(t->dec, (const uint8_t*)G2H(b->mem), (int)b->len, tsUs, durUs);
                if (r < 0) t->errors++;
            }
        }
    }
    RET(0);
}
static void tf_proc_output(CPU* c)
{
    Tf* t = com_host(THIS);
    uint32_t n = (uint32_t)A3; uint64_t bufs = A4, status = ARG(5);
    if (status) ST32(status, 0);
    if (!t || !t->dec || !bufs || n < 1) HRET(0xC00D6D72);
    uint64_t pb = bufs;
    uint64_t pm = LD64(pb + 8), ps = LD64(pb + 16);
    if (mf_dbg()) { static int dbg; if (dbg++ < 10) host_log("[mf] ProcessOutput args obj=%llx codec=%d n=%u buf=%llx: %llx %llx %llx %llx", (unsigned long long)THIS, t->codec, n, (unsigned long long)bufs, (unsigned long long)LD64(pb), (unsigned long long)pm, (unsigned long long)ps, (unsigned long long)LD64(pb + 24)); }
    if (com_kind(ps) != &K_Sample && com_kind(pm) == &K_Sample) { uint64_t tmp = ps; ps = pm; pm = tmp; }
    Sample* s = com_host(ps);
    if (!s || s->nbuf < 1) HRET(0xC00D6D72);
    uint64_t b0 = s->bufs[0];
    Buf* b = com_host(b0);
    if (!b || !b->mem) HRET(0xC00D6D72);
    int info[4] = { 0, 0, 0, 0 };
    if (!uew_mf_peek(t->dec, info)) {
        if (mf_dbg()) { static int np[3]; if (np[t->codec]++ < 6) host_log("[mf] ProcessOutput codec=%d peek=0 (call %d)", t->codec, np[t->codec]); }
        HRET(0xC00D6D72);
    }
    if (t->codec == 2) {
        uint32_t need = (uint32_t)info[0];
        if (need > b->max) {
            static int alog;
            if (mf_dbg() && alog++ < 3) host_log("[mf] ProcessOutput: audio buffer too small (%u < %u)", b->max, need);
            HRET(0xC00D6D72);
        }
        if (!uew_mf_take(t->dec, (uint8_t*)G2H(b->mem), 0, info)) HRET(0xC00D6D72);
        b->len = (uint32_t)info[0]; b->stride = 0; b->w = 0; b->h = 0;
        s->time = (int64_t)info[1] * 10;
        if (info[2] > 0) s->dur = (int64_t)info[2] * 10;
        if (mf_dbg()) { static int ao; if (ao++ < 12) host_log("[mf] ProcessOutput -> audio %u bytes ts=%d dur=%d frames=%d sample=%llx", (unsigned)b->len, info[1], info[2], info[3], (unsigned long long)ps); }
        HRET(0);
    }
    int fw = info[0], fh = info[1];
    int need = fw * fh + (fw * fh) / 2;
    if (need > (int)b->max) {
        static int szlog;
        if (mf_dbg() && szlog++ < 3) host_log("[mf] ProcessOutput: output buffer too small (%u < %d) for %dx%d", b->max, need, fw, fh);
        HRET(0xC00D6D72);
    }
    if (!uew_mf_take(t->dec, (uint8_t*)G2H(b->mem), fw, info)) HRET(0xC00D6D72);
    fw = info[0]; fh = info[1];
    b->len = (uint32_t)(fw * fh + (fw * fh) / 2);
    b->stride = fw; b->w = fw; b->h = fh;
    t->w = fw; t->h = fh;
    s->time = (int64_t)info[2] * 10;
    if (info[3] > 0) s->dur = (int64_t)info[3] * 10;
    if (mf_dbg()) { static int so; if (so++ < 24) host_log("[mf] ProcessOutput -> frame %dx%d ts=%d dur=%d sample=%llx", fw, fh, info[2], info[3], (unsigned long long)ps); }
    RET(0);
}

int mf_create_known(CPU* c, uint64_t clsid, uint64_t out);
static void setup_mf(void);
static uint64_t tf_new(int codec)
{
    setup_mf();
    Tf* t = calloc(1, sizeof *t);
    t->codec = codec; t->dec = 0;
    uint64_t o = new_obj(&K_TF, t, 0);
    t->act = 0;
    MFLOG("transform created codec=%d obj=%llx", codec, (unsigned long long)o);
    return o;
}

/* CoCreateInstance classes: the AAC decoder MFT (CLSID_CMSAACDecMFT) */
int mf_create_known(CPU* c, uint64_t clsid, uint64_t out)
{
    static const uint8_t CLSID_AAC[16] = { 0xa7, 0x86, 0xd1, 0x32, 0x8f, 0x21, 0x75, 0x4c, 0x88, 0x76, 0xdd, 0x77, 0x27, 0x3a, 0x89, 0x99 };
    if (!iid_eq(clsid, CLSID_AAC)) return 0;
    setup_mf();
    uint64_t tf = tf_new(2);
    if (out) STP(out, tf);
    RET(0);
    return 1;
}

/* ---- MFPlat exports ---- */
HLE(MFStartup) { if (mf_dbg()) host_log("[mf] MFStartup ver=%x", (unsigned)A1); RET(0); }
HLE(MFShutdown) { if (mf_dbg()) host_log("[mf] MFShutdown"); RET(0); }
HLE(MFCreateMediaType)
{
    if (mf_dbg()) host_log("[mf] MFCreateMediaType out=%llx", (unsigned long long)A1);
    setup_mf();
    if (A1) ST64(A1, new_attrs_obj(&K_MT, NULL));
    RET(0);
}
HLE(MFCreateAttributes)
{
    if (mf_dbg()) host_log("[mf] MFCreateAttributes out=%llx count=%u", (unsigned long long)A1, (unsigned)A2);
    setup_mf();
    if (A1) ST64(A1, new_attrs_obj(&K_Attr, NULL));
    RET(0);
}
HLE(MFCreateSample)
{
    if (mf_dbg()) host_log("[mf] MFCreateSample out=%llx", (unsigned long long)A1);
    setup_mf();
    Sample* s = calloc(1, sizeof *s);
    uint64_t o = new_obj(&K_Sample, s, 0);
    if (A1) ST64(A1, o);
    RET(0);
}
HLE(MFCreateMemoryBuffer)
{
    if (mf_dbg()) host_log("[mf] MFCreateMemoryBuffer max=%u out=%llx", (unsigned)A1, (unsigned long long)A2);
    setup_mf();
    uint32_t max = (uint32_t)A1;
    Buf* b = calloc(1, sizeof *b);
    b->max = max; b->len = 0; b->mem = g_alloc(max ? max : 1); b->stride = 0;
    uint64_t o = new_obj(&K_Buf, b, 0);
    if (A2) ST64(A2, o);
    RET(0);
}
HLE(MFCreateAlignedMemoryBuffer)
{
    if (mf_dbg()) host_log("[mf] MFCreateAlignedMemoryBuffer max=%u align=%u out=%llx", (unsigned)A1, (unsigned)A2, (unsigned long long)A3);
    setup_mf();
    uint32_t max = (uint32_t)A1;
    Buf* b = calloc(1, sizeof *b);
    b->max = max; b->len = 0; b->mem = g_alloc(max ? max : 1); b->stride = 0;
    uint64_t o = new_obj(&K_Buf, b, 0);
    if (A3) ST64(A3, o);
    RET(0);
}
HLE(MFCreateDXGIDeviceManager)
{
    if (mf_dbg()) host_log("[mf] MFCreateDXGIDeviceManager");
    if (A1) ST32(A1, 0);
    if (A2) ST64(A2, 0);
    RET(0x80004001);
}
HLE(MFCreateWaveFormatExFromMFMediaType)
{
    setup_mf();
    uint64_t mt = A1, ppWF = A2, pcb = A3; uint32_t flags = (uint32_t)A4;
    if (ppWF) ST64(ppWF, 0);
    if (pcb) ST32(pcb, 0);
    Attrs* a = com_host(mt);
    if (mf_dbg()) { AEnt* se = a ? a_find(a, K_SUBTYPE) : NULL; char ss[33] = ""; if (se && se->type == AT_GUID) hex16(se->g, ss); host_log("[mf] MFCreateWaveFormatExFromMFMediaType mt=%llx attrs=%d sub=%s flags=%x", (unsigned long long)mt, a ? a->n : -1, ss, flags); }
    if (!a) RET(0x80070057);
    AEnt* e;
    uint32_t ch = (e = a_find(a, K_AUDIO_CH)) && e->type == AT_U32 ? e->u32 : 2;
    uint32_t rate = (e = a_find(a, K_AUDIO_SR)) && e->type == AT_U32 ? e->u32 : 48000;
    uint32_t bits = (e = a_find(a, K_AUDIO_BITS)) && e->type == AT_U32 ? e->u32 : 16;
    uint32_t bps = (e = a_find(a, K_AUDIO_BPS)) && e->type == AT_U32 ? e->u32 : rate * ch * (bits / 8);
    uint16_t tag = 1;
    static const uint8_t G_FLOAT[16] = { 0x03, 0, 0, 0, 0, 0, 0x10, 0, 0x80, 0, 0, 0xaa, 0, 0x38, 0x9b, 0x71 };
    e = a_find(a, K_SUBTYPE);
    if (e && e->type == AT_GUID && guid_eq(e->g, G_FLOAT)) tag = 3;
    uint16_t align = (uint16_t)(ch * (bits / 8));
    uint32_t size = 40;   /* WAVEFORMATEXTENSIBLE: Electra requires at least this much */
    uint64_t p = g_alloc(size);
    memset(G2H(p), 0, size);
    ST16(p + 0, (uint16_t)(tag == 1 ? 0xFFFE : tag)); ST16(p + 2, (uint16_t)ch); ST32(p + 4, rate); ST32(p + 8, bps);
    ST16(p + 12, align); ST16(p + 14, (uint16_t)bits); ST16(p + 16, 22);
    ST16(p + 18, (uint16_t)bits);                       /* wValidBitsPerSample */
    ST32(p + 20, ch == 2 ? 3u : (ch == 1 ? 4u : 0u));   /* dwChannelMask */
    memcpy(G2H(p + 24), tag == 3 ? G_FLOAT : G_PCM, 16); /* SubFormat */
    if (ppWF) ST64(ppWF, p);
    if (pcb) ST32(pcb, size);
    if (mf_dbg()) host_log("[mf] WaveFormatEx tag=%u ch=%u rate=%u bps=%u align=%u bits=%u size=%u", (unsigned)tag, (unsigned)ch, (unsigned)rate, (unsigned)bps, (unsigned)align, (unsigned)bits, (unsigned)size);
    RET(0);
}
HLE(MFCreateSourceResolver) { if (A1) ST64(A1, 0); RET(0x80004001); }
HLE(MFPutWorkItem) { RET(0x80004001); }
HLE(MFCreateAsyncResult) { if (A3) ST64(A3, 0); RET(0x80004001); }
HLE(MFInvokeCallback) { RET(0x80004001); }
HLE(MFCreateEventQueue) { if (A1) ST64(A1, 0); RET(0x80004001); }

static int codec_from_subtype(const uint8_t* sub)
{
    if (!sub) return 0;
    if (guid_eq(sub, G_H264)) return 0;
    if (guid_eq(sub, G_H265)) return 1;
    /* AAC / MP3 audio subtypes */
    return 2;
}
HLE(MFTEnumEx)
{
    setup_mf();
    uint8_t cat[16], in_major[16], sub[16];
    memset(cat, 0, 16); memset(in_major, 0, 16); memset(sub, 0, 16);
    if (guid_at(A1)) memcpy(cat, G2H(A1), 16);
    if (guid_at(A3)) { memcpy(in_major, G2H(A3), 16); memcpy(sub, G2H(A3 + 16), 16); }
    int codec = codec_from_subtype(sub);
    if (mf_dbg()) { char sc[33], ss[33]; hex16(cat, sc); hex16(sub, ss); host_log("[mf] MFTEnumEx cat=%s flags=%x in=%s", sc, (unsigned)A2, ss); }
    Act* a = calloc(1, sizeof *a); a->codec = codec;
    uint64_t act = new_obj(&K_Act, a, 0);
    uint64_t arr = g_alloc(16); ST64(arr, act); ST64(arr + 8, 0);
    if (ARG(5)) ST64(ARG(5), arr);
    if (ARG(6)) ST32(ARG(6), 1);
    RET(0);
}

static void setup_mf(void)
{
    static int done;
    if (done) return; done = 1;
    attr_slots(&K_Attr); attr_slots(&K_MT); attr_slots(&K_Act); attr_slots(&K_Sample);
    K_MT.slots[33] = mt_get_major_ok; K_MT.slots[34] = mt_is_compressed; K_MT.slots[35] = mt_is_equal; K_MT.slots[36] = mt_get_rep; K_MT.slots[37] = mt_get_rep;
    K_Act.slots[33] = act_activate; K_Act.slots[34] = act_shutdown; K_Act.slots[35] = act_detach;
    K_Sample.slots[33] = sa_get_flags; K_Sample.slots[34] = sa_set_flags; K_Sample.slots[35] = sa_get_time; K_Sample.slots[36] = sa_set_time;
    K_Sample.slots[37] = sa_get_dur; K_Sample.slots[38] = sa_set_dur; K_Sample.slots[39] = sa_bufcount; K_Sample.slots[40] = sa_get_buf;
    K_Sample.slots[41] = sa_conv_contig; K_Sample.slots[42] = sa_add_buf; K_Sample.slots[43] = at_fail; K_Sample.slots[44] = sa_remove_all;
    K_Sample.slots[45] = sa_total_len; K_Sample.slots[46] = sa_copy_buf;
    K_Buf.slots[0] = mf_qi; K_Buf.slots[1] = mf_addref; K_Buf.slots[2] = mf_release;
    K_Buf.slots[3] = buf_lock; K_Buf.slots[4] = buf_unlock; K_Buf.slots[5] = buf_get_len; K_Buf.slots[6] = buf_set_len; K_Buf.slots[7] = buf_get_max;
    com_iunknown(&K_Buf2); K_Buf2.slots[0] = mf_qi; K_Buf2.slots[1] = buf2_addref; K_Buf2.slots[2] = buf2_release;
    K_Buf2.slots[3] = buf2_lock; K_Buf2.slots[4] = buf2_unlock; K_Buf2.slots[5] = buf2_pitch; K_Buf2.slots[6] = buf2_iscontig;
    K_Buf2.slots[7] = buf2_contiglen; K_Buf2.slots[8] = buf2_copyto; K_Buf2.slots[9] = buf2_copyfrom;
    K_TF.slots[0] = mf_qi; K_TF.slots[1] = mf_addref; K_TF.slots[2] = mf_release;
    K_TF.slots[3] = tf_stream_limits; K_TF.slots[4] = tf_stream_count; K_TF.slots[5] = tf_stream_ids; K_TF.slots[6] = tf_in_info; K_TF.slots[7] = tf_out_info;
    K_TF.slots[8] = tf_get_attr; K_TF.slots[9] = tf_get_in_attr; K_TF.slots[10] = tf_get_out_attr; K_TF.slots[11] = at_fail; K_TF.slots[12] = at_fail;
    K_TF.slots[13] = tf_get_avail_in; K_TF.slots[14] = tf_get_avail_out; K_TF.slots[15] = tf_set_in; K_TF.slots[16] = tf_set_out;
    K_TF.slots[17] = tf_get_in_cur; K_TF.slots[18] = tf_get_out_cur; K_TF.slots[19] = tf_in_status; K_TF.slots[20] = tf_out_status;
    K_TF.slots[21] = tf_set_bounds; K_TF.slots[22] = tf_proc_event; K_TF.slots[23] = tf_proc_message; K_TF.slots[24] = tf_proc_input; K_TF.slots[25] = tf_proc_output;
    /* 32-bit stdcall argument counts (not needed by the wasm64 target, keeps com_finalize quiet) */
    (void)mt_get_major;
    (void)rdkey;
    (void)at_set_u64;
    (void)buf_get_max;
    K_Buf.nslots = 8;
}
