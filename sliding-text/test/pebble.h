// Minimal host-side SDK double for the watchface's app lifecycle and animation scheduler.
#pragma once
#include <assert.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <time.h>

typedef struct { int16_t x, y; } GPoint;
typedef struct { int16_t w, h; } GSize;
typedef struct { GPoint origin; GSize size; } GRect;
#define GRect(x, y, w, h) ((GRect) {{x, y}, {w, h}})
#define ARRAY_LENGTH(x) (sizeof(x) / sizeof(*(x)))
#define PBL_IF_ROUND_ELSE(r, s) (s)
typedef struct { GRect frame; } Layer;
typedef struct { Layer layer; const char *text; } TextLayer;
typedef struct { Layer root; } Window;
typedef void *GFont;
typedef int TimeUnits;
typedef uint32_t AnimationProgress;
typedef struct Animation Animation;
typedef struct AnimationImplementation {
  void (*update)(Animation *, AnimationProgress);
} AnimationImplementation;
struct Animation {
  const AnimationImplementation *implementation;
  bool scheduled;
};
typedef struct { void (*change)(AnimationProgress, void *); } UnobstructedAreaHandlers;
enum { GTextAlignmentCenter, GTextAlignmentLeft, GColorBlack, GColorWhite, GColorClear, MINUTE_UNIT };
#define ANIMATION_DURATION_INFINITE UINT32_MAX
#define FONT_KEY_BITHAM_42_BOLD "bold"
#define FONT_KEY_BITHAM_42_LIGHT "light"
#define FONT_KEY_GOTHIC_14 "gothic"
#define RESOURCE_ID_FONT_GOTHAM_BOLD_50 1
#define RESOURCE_ID_FONT_GOTHAM_LIGHT_50 2
#define RESOURCE_ID_FONT_GOTHAM_BOLD_40 3
#define RESOURCE_ID_FONT_GOTHAM_LIGHT_32 4

Animation *animation_create(void);
bool animation_set_duration(Animation *, uint32_t);
bool animation_set_implementation(Animation *, const AnimationImplementation *);
bool animation_schedule(Animation *);
bool animation_is_scheduled(Animation *);
bool animation_unschedule(Animation *);
bool animation_destroy(Animation *);
void tick_timer_service_subscribe(TimeUnits, void (*)(struct tm *, TimeUnits));
void tick_timer_service_unsubscribe(void);
static inline Window *window_create(void) {
  Window *w = calloc(1, sizeof(*w)); assert(w);
  w->root.frame = GRect(0, 0, 144, 168); return w;
}
static inline void window_destroy(Window *w) { free(w); }
static inline void window_set_background_color(Window *w, int c) {(void) w; (void) c;}
static inline Layer *window_get_root_layer(Window *w) {return &w->root;}
static inline TextLayer *text_layer_create(GRect r) {
  TextLayer *t = calloc(1, sizeof(*t)); assert(t); t->layer.frame = r; return t;
}
static inline void text_layer_destroy(TextLayer *t) {free(t);}
static inline void text_layer_set_text_alignment(TextLayer *t, int a) {(void) t; (void) a;}
static inline void text_layer_set_background_color(TextLayer *t, int c) {(void) t; (void) c;}
static inline void text_layer_set_text_color(TextLayer *t, int c) {(void) t; (void) c;}
static inline void text_layer_set_font(TextLayer *t, GFont f) {(void) t; (void) f;}
static inline void text_layer_set_text(TextLayer *t, const char *s) {t->text = s;}
static inline const char *text_layer_get_text(TextLayer *t) {return t->text;}
static inline Layer *text_layer_get_layer(TextLayer *t) {return &t->layer;}
static inline GRect layer_get_frame(Layer *l) {return l->frame;}
static inline GRect layer_get_unobstructed_bounds(Layer *l) {return l->frame;}
static inline void layer_set_frame(Layer *l, GRect r) {l->frame = r;}
static inline void layer_add_child(Layer *p, Layer *c) {(void) p; (void) c;}
static inline void layer_set_hidden(Layer *l, bool h) {(void) l; (void) h;}
static inline void layer_mark_dirty(Layer *l) {(void) l;}
static inline GFont fonts_get_system_font(const char *s) {return (void *) s;}
static inline int resource_get_handle(int h) {return h;}
static inline GFont fonts_load_custom_font(int h) {(void) h; return (void *) 1;}
static inline void fonts_unload_custom_font(GFont f) {(void) f;}
static inline void unobstructed_area_service_subscribe(UnobstructedAreaHandlers h, void *c) {(void) h; (void) c;}
static inline void unobstructed_area_service_unsubscribe(void) {}
static inline void window_stack_push(Window *w, bool a) {(void) w; (void) a;}
static inline void app_event_loop(void) {}
