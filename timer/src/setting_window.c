// The duration picker drawing and animations come from
// https://github.com/PotatoFi/pebble-picker, which adapts them from PebbleOS:
// SPDX-FileCopyrightText: 2024 Google LLC
// SPDX-License-Identifier: Apache-2.0

/*******************************************************************************
 * FILENAME :        setting_window.c
 *
 * DESCRIPTION :
 *      Setting screen to select a time duration
 *
 * PUBLIC FUNCTIONS :
 *      SettingWindow   *setting_window_create(SettingWindowCallbacks
 *                          setting_window_callbacks);
 *      void            setting_window_destroy(SettingWindow *setting_window);
 *      void            setting_window_push(SettingWindow *setting_window,
 *                          bool animated);
 *      void            setting_window_pop(SettingWindow *setting_window,
 *                          bool animated);
 *      bool            setting_window_get_topmost_window(SettingWindow
 *                          *setting_window);
 *      void            setting_window_set_timer(SettingWindow *setting_window,
 *                          CountdownTimer *countdown_timer);
 *      CountdownTimer  *setting_window_get_timer(SettingWindow
 *                          *setting_window);
 *      void            setting_window_set_highlight_color(SettingWindow
 *                          *setting_window, GColor color);
 *
 * AUTHOR :         Eric Phillips        START DATE :    07/12/15
 *
 */

#include <pebble.h>
#include "setting_window.h"
#include "countdown_timer.h"

#define MSEC_IN_SEC 1000
#define MSEC_IN_MIN 60000
#define MSEC_IN_HR 3600000
#define MIN_IN_HR 60
#define HR_IN_DAY 24

#define TIMELINE_MINIMUM_DURATION 900000 // milliseconds

// Fields, in order
#define FIELD_HOUR 0
#define NUM_FIELDS 3 // hours, minutes, seconds

// Layout, matching the Alarms app on each watch. The numbers after each font are
// its line height and the blank space above its capitals and digits.
#if defined(PBL_PLATFORM_EMERY) || defined(PBL_PLATFORM_GABBRO)

#define TITLE_FONT FONT_KEY_GOTHIC_24_BOLD
#define TITLE_FONT_SIZE 24
#define TITLE_FONT_TOP 10
// In the firmware but not listed in the SDK, so named by its string
#define CELL_FONT "RESOURCE_ID_GOTHIC_36_BOLD"
#define CELL_FONT_SIZE 36
#define CELL_FONT_TOP 14
#define HEADER_FONT FONT_KEY_GOTHIC_18_BOLD
#define HEADER_FONT_SIZE 18
#define HEADER_FONT_TOP 7
#define BODY_FONT FONT_KEY_GOTHIC_24_BOLD
#define BODY_FONT_SIZE 24

#else

#define TITLE_FONT FONT_KEY_GOTHIC_18_BOLD
#define TITLE_FONT_SIZE 18
#define TITLE_FONT_TOP 7
#define CELL_FONT FONT_KEY_GOTHIC_28_BOLD
#define CELL_FONT_SIZE 28
#define CELL_FONT_TOP 10
#define HEADER_FONT FONT_KEY_GOTHIC_14_BOLD
#define HEADER_FONT_SIZE 14
#define HEADER_FONT_TOP 5
#define BODY_FONT FONT_KEY_GOTHIC_18_BOLD
#define BODY_FONT_SIZE 18

#endif

#if defined(PBL_PLATFORM_CHALK)
#define CELL_WIDTH 40
#define CELL_HEIGHT 40
#define CELL_PADDING 4
#define CELL_CORNER_RADIUS 19
#define CELL_CORNERS GCornersAll
#define PICKER_Y 70
#elif defined(PBL_PLATFORM_EMERY)
#define CELL_WIDTH 56
#define CELL_HEIGHT 54
#define CELL_PADDING 6
#define CELL_CORNER_RADIUS 1
#define CELL_CORNERS GCornerNone
#define PICKER_Y 87
#elif defined(PBL_PLATFORM_GABBRO)
#define CELL_WIDTH 56
#define CELL_HEIGHT 54
#define CELL_PADDING 6
#define CELL_CORNER_RADIUS 26
#define CELL_CORNERS GCornersAll
#define PICKER_Y 103
#else
#define CELL_WIDTH 40
#define CELL_HEIGHT 34
#define CELL_PADDING 4
#define CELL_CORNER_RADIUS 1
#define CELL_CORNERS GCornerNone
#define PICKER_Y 67
#endif

// Behavior and animation timing
#define REPEAT_INTERVAL_MS 100
#define FAST_STEP_AFTER_REPEATS 10
#define FAST_STEP 2

#define BUMP_TEXT_DURATION_MS 107
#define BUMP_SETTLE_DURATION_MS 214
#define SETTLE_HEIGHT_DIFF 6
#define SLIDE_DURATION_MS 107
#define SLIDE_SETTLE_DURATION_MS 179



/*******************************************************************************
 * STRUCTURE DEFINITION
 */

/*
 * the structure of a SettingWindow
 */

struct SettingWindow {
  Window          *window;            //< main window
  TextLayer       *title;             //< title text above the fields
  TextLayer       *header;            //< "Ends at" below the fields
  TextLayer       *body;              //< end time below the header
  Layer           *cells;             //< the duration fields
  GColor          highlight_color;    //< color for selection highlights
  StatusBarLayer  *status;            //< status bar for Basalt
  SettingWindowCallbacks callbacks;   //< callbacks

  CountdownTimer  *countdown_timer;   //< timer associated being set
  int32_t         field_values[NUM_FIELDS];  //< values of selection fields
  int8_t          field_selection;    //< index of selected field

  // Value change ("bump") animation
  Animation       *bump_animation;
  int8_t          pending_delta;      //< applied when the text reaches the cell edge
  bool            bump_is_upwards;
  int8_t          bump_text_progress;    //< 0 to 100
  int8_t          bump_settle_progress;  //< 0 to 100

  // Field change ("slide") animation
  Animation       *slide_animation;
  int8_t          pending_move;       //< -1 or +1 while sliding
  int8_t          slide_direction;
  int8_t          slide_progress;         //< 0 to 100
  int8_t          slide_settle_progress;  //< 100 to 0
};



/*******************************************************************************
 * PRIVATE FUNCTIONS
 */

static int64_t prv_get_duration(const SettingWindow *setting_window) {
  return (int64_t)setting_window->field_values[0] * MSEC_IN_HR +
    (int64_t)setting_window->field_values[1] * MSEC_IN_MIN +
    (int64_t)setting_window->field_values[2] * MSEC_IN_SEC;
}



/*
 * update the text below the fields
 *
 * the end time is shown for timers long enough to get a timeline pin
 */

static void update_sub_text(SettingWindow *setting_window) {
  int64_t duration = prv_get_duration(setting_window);
  bool hidden = duration < TIMELINE_MINIMUM_DURATION;
  layer_set_hidden(text_layer_get_layer(setting_window->header), hidden);
  layer_set_hidden(text_layer_get_layer(setting_window->body), hidden);
  if (hidden) {
    return;
  }

  // format into time parts
  time_t end = ((int64_t)time(NULL) * 1000 + (int64_t)time_ms(NULL, NULL) + duration) / 1000;
  static char buff[] = "00:00 AM";
  struct tm *tick_time = localtime(&end);
  strftime(buff, sizeof(buff), clock_is_24h_style() ? "%k:%M" : "%l:%M %p", tick_time);
  // skip the space padding single digit hours, so the text stays centered
  text_layer_set_text(setting_window->body, (buff[0] == ' ') ? buff + 1 : buff);
}



/*
 * change the selected field, wrapping without carrying into its neighbor
 */

static void prv_step(SettingWindow *setting_window, int delta) {
  int8_t index = setting_window->field_selection;
  int32_t count = (index == FIELD_HOUR) ? HR_IN_DAY : MIN_IN_HR;
  setting_window->field_values[index] =
    (setting_window->field_values[index] + delta + count) % count;
  update_sub_text(setting_window);
  layer_mark_dirty(setting_window->cells);
}



static void prv_apply_pending_delta(SettingWindow *setting_window) {
  if (setting_window->pending_delta) {
    int delta = setting_window->pending_delta;
    setting_window->pending_delta = 0;
    prv_step(setting_window, delta);
  }
}



static void prv_apply_pending_move(SettingWindow *setting_window) {
  setting_window->field_selection += setting_window->pending_move;
  setting_window->pending_move = 0;
}



/*
 * jump to the end state of any running animation
 */

static void prv_finish_animations(SettingWindow *setting_window) {
  prv_apply_pending_delta(setting_window);
  prv_apply_pending_move(setting_window);
  animation_unschedule(setting_window->bump_animation);
  animation_unschedule(setting_window->slide_animation);
  setting_window->bump_text_progress = 0;
  setting_window->bump_settle_progress = 0;
  setting_window->slide_progress = 0;
  setting_window->slide_settle_progress = 0;
  layer_mark_dirty(setting_window->cells);
}



/*******************************************************************************
 * DRAWING
 */

// The fields are centered horizontally as a group
static int prv_cell_x(int width, int index) {
  int total = NUM_FIELDS * (CELL_WIDTH + CELL_PADDING) - CELL_PADDING;
  return (width - total) / 2 + index * (CELL_WIDTH + CELL_PADDING);
}



// Extra cell height while a value change settles
static int prv_bump_offset(const SettingWindow *setting_window) {
  if (!setting_window->bump_settle_progress) {
    return 0;
  }
  return SETTLE_HEIGHT_DIFF -
    (SETTLE_HEIGHT_DIFF * setting_window->bump_settle_progress) / 100;
}



static void prv_fill_cell(GContext *ctx, GRect rect, GColor color) {
  graphics_context_set_fill_color(ctx, color);
  graphics_fill_rect(ctx, rect, CELL_CORNER_RADIUS, CELL_CORNERS);
}



static void prv_cells_update_proc(Layer *layer, GContext *ctx) {
  SettingWindow *setting_window = *(SettingWindow**)layer_get_data(layer);
  int width = layer_get_bounds(layer).size.w;
  int selected = setting_window->field_selection;
  int bump = prv_bump_offset(setting_window);

  // backgrounds
  for (int i = 0; i < NUM_FIELDS; i++) {
    GRect rect = GRect(prv_cell_x(width, i), 0, CELL_WIDTH, CELL_HEIGHT);
    if (i == selected) {
      // going up, the top jumps and the bottom stays; going down, the reverse
      rect.size.h += bump;
      if (setting_window->bump_is_upwards) {
        rect.origin.y -= bump;
      }
    }
    bool highlighted = (i == selected) && !setting_window->slide_progress;
    prv_fill_cell(ctx, rect, highlighted ? setting_window->highlight_color : GColorDarkGray);
  }

  // the highlight moving to a neighbor, overshooting by the cell padding
  if (setting_window->slide_progress) {
    int direction = setting_window->slide_direction;
    int distance = CELL_WIDTH + ((direction > 0) ? CELL_PADDING : 2 * CELL_PADDING);
    int x = prv_cell_x(width, selected) +
      direction * (distance * setting_window->slide_progress) / 100;
    int cell_width = CELL_WIDTH + (CELL_PADDING * setting_window->slide_progress) / 100;
    prv_fill_cell(ctx, GRect(x, 0, cell_width, CELL_HEIGHT), setting_window->highlight_color);
  }

  // the overshoot receding after a slide
  if (setting_window->slide_settle_progress) {
    int extra = (CELL_PADDING * setting_window->slide_settle_progress) / 100;
    int x = prv_cell_x(width, selected) - ((setting_window->slide_direction < 0) ? extra : 0);
    prv_fill_cell(ctx, GRect(x, 0, CELL_WIDTH + extra, CELL_HEIGHT),
      setting_window->highlight_color);
  }

  // digits
  GFont font = fonts_get_system_font(CELL_FONT);
  graphics_context_set_text_color(ctx, GColorWhite);
  for (int i = 0; i < NUM_FIELDS; i++) {
    char text[12];
    snprintf(text, sizeof(text), "%02d", (int)setting_window->field_values[i]);

    int height = CELL_HEIGHT + ((i == selected) ? bump : 0);
    int y = (height / 2) - ((CELL_FONT_SIZE - CELL_FONT_TOP) / 2) - CELL_FONT_TOP;
    if (i == selected) {
      int travel = (setting_window->bump_text_progress * CELL_FONT_TOP) / 100;
      y += setting_window->bump_is_upwards ? -(bump + travel) : travel;
    }
    graphics_draw_text(ctx, text, font, GRect(prv_cell_x(width, i), y, CELL_WIDTH, height),
      GTextOverflowModeFill, GTextAlignmentCenter, NULL);
  }
}



/*******************************************************************************
 * ANIMATIONS
 */

static int8_t prv_percent(AnimationProgress progress) {
  return (100 * progress) / ANIMATION_NORMALIZED_MAX;
}

static void prv_bump_text_update(Animation *animation, const AnimationProgress progress) {
  SettingWindow *setting_window = animation_get_context(animation);
  setting_window->bump_text_progress = prv_percent(progress);
  layer_mark_dirty(setting_window->cells);
}

static void prv_bump_text_stopped(Animation *animation, bool finished, void *context) {
  SettingWindow *setting_window = context;
  if (finished) {
    setting_window->bump_text_progress = 0;
    prv_apply_pending_delta(setting_window);
  }
}

static void prv_bump_settle_update(Animation *animation, const AnimationProgress progress) {
  SettingWindow *setting_window = animation_get_context(animation);
  setting_window->bump_settle_progress = prv_percent(progress);
  layer_mark_dirty(setting_window->cells);
}

static void prv_bump_settle_stopped(Animation *animation, bool finished, void *context) {
  SettingWindow *setting_window = context;
  setting_window->bump_settle_progress = 0;
}

static void prv_slide_update(Animation *animation, const AnimationProgress progress) {
  SettingWindow *setting_window = animation_get_context(animation);
  setting_window->slide_progress = prv_percent(progress);
  layer_mark_dirty(setting_window->cells);
}

static void prv_slide_stopped(Animation *animation, bool finished, void *context) {
  SettingWindow *setting_window = context;
  if (finished) {
    setting_window->slide_progress = 0;
    prv_apply_pending_move(setting_window);
  }
}

static void prv_slide_settle_update(Animation *animation, const AnimationProgress progress) {
  SettingWindow *setting_window = animation_get_context(animation);
  setting_window->slide_settle_progress = 100 - prv_percent(progress);
  layer_mark_dirty(setting_window->cells);
}

static void prv_slide_settle_stopped(Animation *animation, bool finished, void *context) {
  SettingWindow *setting_window = context;
  setting_window->slide_settle_progress = 0;
}

static const AnimationImplementation s_bump_text = { .update = prv_bump_text_update };
static const AnimationImplementation s_bump_settle = { .update = prv_bump_settle_update };
static const AnimationImplementation s_slide = { .update = prv_slide_update };
static const AnimationImplementation s_slide_settle = { .update = prv_slide_settle_update };

static Animation *prv_create_animation(SettingWindow *setting_window,
    const AnimationImplementation *implementation, AnimationStoppedHandler stopped,
    int duration_ms, AnimationCurve curve) {
  Animation *animation = animation_create();
  animation_set_implementation(animation, implementation);
  animation_set_duration(animation, duration_ms);
  animation_set_curve(animation, curve);
  animation_set_handlers(animation, (AnimationHandlers) { .stopped = stopped }, setting_window);
  return animation;
}

static void prv_animate_value(SettingWindow *setting_window, int delta) {
  setting_window->pending_delta = delta;
  setting_window->bump_is_upwards = (delta > 0);
  setting_window->bump_animation = animation_sequence_create(
    prv_create_animation(setting_window, &s_bump_text, prv_bump_text_stopped,
      BUMP_TEXT_DURATION_MS, AnimationCurveEaseIn),
    prv_create_animation(setting_window, &s_bump_settle, prv_bump_settle_stopped,
      BUMP_SETTLE_DURATION_MS, AnimationCurveEaseOut),
    NULL);
  animation_schedule(setting_window->bump_animation);
}

static void prv_animate_move(SettingWindow *setting_window, int direction) {
  setting_window->pending_move = direction;
  setting_window->slide_direction = direction;
  setting_window->slide_animation = animation_sequence_create(
    prv_create_animation(setting_window, &s_slide, prv_slide_stopped,
      SLIDE_DURATION_MS, AnimationCurveEaseIn),
    prv_create_animation(setting_window, &s_slide_settle, prv_slide_settle_stopped,
      SLIDE_SETTLE_DURATION_MS, AnimationCurveEaseOut),
    NULL);
  animation_schedule(setting_window->slide_animation);
}



/*******************************************************************************
 * CALLBACKS
 */

static void prv_up_down_handler(ClickRecognizerRef recognizer, void *context) {
  SettingWindow *setting_window = context;
  int direction = (click_recognizer_get_button_id(recognizer) == BUTTON_ID_UP) ? 1 : -1;

  prv_finish_animations(setting_window);
  if (click_recognizer_is_repeating(recognizer)) {
    // no animation while held
    bool fast = click_number_of_clicks_counted(recognizer) > FAST_STEP_AFTER_REPEATS;
    prv_step(setting_window, direction * (fast ? FAST_STEP : 1));
  } else {
    prv_animate_value(setting_window, direction);
  }
}

static void prv_select_handler(ClickRecognizerRef recognizer, void *context) {
  SettingWindow *setting_window = context;
  prv_finish_animations(setting_window);
  if (setting_window->field_selection < NUM_FIELDS - 1) {
    prv_animate_move(setting_window, 1);
  } else {
    setting_window->callbacks.setting_complete(prv_get_duration(setting_window), setting_window);
  }
}

static void prv_back_handler(ClickRecognizerRef recognizer, void *context) {
  SettingWindow *setting_window = context;
  prv_finish_animations(setting_window);
  if (setting_window->field_selection > 0) {
    prv_animate_move(setting_window, -1);
  } else {
    window_stack_pop(true);
  }
}

static void prv_click_config_provider(void *context) {
  window_single_repeating_click_subscribe(BUTTON_ID_UP, REPEAT_INTERVAL_MS, prv_up_down_handler);
  window_single_repeating_click_subscribe(BUTTON_ID_DOWN, REPEAT_INTERVAL_MS,
    prv_up_down_handler);
  window_single_click_subscribe(BUTTON_ID_SELECT, prv_select_handler);
  window_single_click_subscribe(BUTTON_ID_BACK, prv_back_handler);
}



/*******************************************************************************
 * API FUNCTIONS
 */

/*
 * create a new SettingWindow and return a pointer to it
 * this includes creating all its children layers but
 * does not push it onto the window stack
 */

SettingWindow *setting_window_create(SettingWindowCallbacks setting_window_callbacks) {
  SettingWindow *setting_window = (SettingWindow*)malloc(sizeof(SettingWindow));
  if (setting_window != NULL) {

    *setting_window = (SettingWindow) { .callbacks = setting_window_callbacks };

    return setting_window;
  }
  return NULL;
}



/*
 * destroy a previously created SettingWindow
 */

void setting_window_destroy(SettingWindow *setting_window) {
  if (setting_window != NULL) {
    free(setting_window);
    setting_window = NULL;
    return;
  }
}


// A single centered line of text. The extra half line leaves room for descenders.
static TextLayer *prv_create_text_layer(Layer *parent, int y, const char *font_key,
    int font_size) {
  GRect frame = GRect(0, y, layer_get_bounds(parent).size.w, font_size + font_size / 2);
  TextLayer *text_layer = text_layer_create(frame);
  text_layer_set_font(text_layer, fonts_get_system_font(font_key));
  text_layer_set_text_alignment(text_layer, GTextAlignmentCenter);
  text_layer_set_background_color(text_layer, GColorClear);
  layer_add_child(parent, text_layer_get_layer(text_layer));
  return text_layer;
}



static void prv_window_load(Window* window){
  SettingWindow *setting_window = window_get_user_data(window);
  // get window parameters
  Layer *root = window_get_root_layer(window);
  GRect bounds = layer_get_bounds(root);

  // title, centered between the status bar and the fields
  int title_y = (STATUS_BAR_LAYER_HEIGHT + PICKER_Y) / 2 -
    (TITLE_FONT_SIZE - TITLE_FONT_TOP) / 2 - TITLE_FONT_TOP;
  setting_window->title = prv_create_text_layer(root, title_y, TITLE_FONT, TITLE_FONT_SIZE);
  text_layer_set_text(setting_window->title, "Set Timer");

  // header and body, centered as one block below the fields. Round screens keep
  // a margin at the bottom to match the status bar.
  int bottom = bounds.size.h - PBL_IF_ROUND_ELSE(STATUS_BAR_LAYER_HEIGHT, 0);
  int info_y = (PICKER_Y + CELL_HEIGHT + bottom) / 2 -
    (HEADER_FONT_SIZE + BODY_FONT_SIZE - HEADER_FONT_TOP) / 2 - HEADER_FONT_TOP;
  setting_window->header = prv_create_text_layer(root, info_y, HEADER_FONT, HEADER_FONT_SIZE);
  text_layer_set_text(setting_window->header, "Ends at");
  setting_window->body = prv_create_text_layer(root, info_y + HEADER_FONT_SIZE, BODY_FONT,
    BODY_FONT_SIZE);

  // duration fields
  setting_window->field_selection = 0;
  setting_window->cells = layer_create_with_data(
    GRect(0, PICKER_Y, bounds.size.w, CELL_HEIGHT), sizeof(SettingWindow*));
  *(SettingWindow**)layer_get_data(setting_window->cells) = setting_window;
  layer_set_clips(setting_window->cells, false); // the bump draws outside the frame
  layer_set_update_proc(setting_window->cells, prv_cells_update_proc);
  layer_add_child(root, setting_window->cells);

  // create status bar
  setting_window->status = status_bar_layer_create();
  status_bar_layer_set_colors(setting_window->status, GColorClear, GColorBlack);
#ifndef PBL_ROUND
  status_bar_layer_set_separator_mode(setting_window->status, StatusBarLayerSeparatorModeDotted);
#endif
  layer_add_child(root, status_bar_layer_get_layer(setting_window->status));

  update_sub_text(setting_window);
}

static void prv_window_unload(Window* window){
  SettingWindow *setting_window = window_get_user_data(window);
  prv_finish_animations(setting_window);
  status_bar_layer_destroy(setting_window->status);
  layer_destroy(setting_window->cells);
  text_layer_destroy(setting_window->body);
  text_layer_destroy(setting_window->header);
  text_layer_destroy(setting_window->title);
  window_destroy(setting_window->window);
  setting_window->window = NULL;
}



/*
 * push the window onto the stack
 */
void setting_window_push(SettingWindow *setting_window, bool animated) {
  if (setting_window->window == NULL) {
    setting_window->window = window_create();
    window_set_user_data(setting_window->window, setting_window);
    window_set_window_handlers(setting_window->window,
      (WindowHandlers){
        .load = prv_window_load,
        .unload = prv_window_unload
      });
    window_set_click_config_provider_with_context(setting_window->window,
      prv_click_config_provider, setting_window);
  }
  if (setting_window->window) {
    window_stack_push(setting_window->window, animated);
  }
}



/*
 * pop the window off the stack
 */

void setting_window_pop(SettingWindow *setting_window, bool animated) {
  if (setting_window->window) {
    window_stack_remove(setting_window->window, animated);
  }
}



/*
 * gets whether it is the topmost window on the stack
 */

bool setting_window_get_topmost_window(SettingWindow *setting_window) {
  return window_stack_get_top_window() == setting_window->window;
}



/*
 * sets the CountdownTimer associated with the SettingWindow
 *
 * used to identify if this was an update to an existing timer or a new one
 */

void setting_window_set_timer(SettingWindow *setting_window, CountdownTimer *countdown_timer) {
  setting_window->countdown_timer = countdown_timer;
  // set selection values if a timer was passed in
  int64_t duration = 0;
  if (setting_window->countdown_timer) {
    duration = countdown_timer_get_duration(setting_window->countdown_timer);
  }
  setting_window->field_values[0] = duration / MSEC_IN_HR;
  setting_window->field_values[1] = duration % MSEC_IN_HR / MSEC_IN_MIN;
  setting_window->field_values[2] = duration % MSEC_IN_MIN / MSEC_IN_SEC;
  // change text
  if (setting_window->window) {
    update_sub_text(setting_window);
  }
}



/*
 * gets the CountdownTimer associated with this SettingWindow
 *
 * used to identify if this was an update to an existing timer or a new one
 */

CountdownTimer *setting_window_get_timer(SettingWindow *setting_window) {
  return setting_window->countdown_timer;
}



/*
 * set highlight color of this window
 * this is the overall color scheme used
 */

void setting_window_set_highlight_color(SettingWindow *setting_window, GColor color) {
  setting_window->highlight_color = color;
}
