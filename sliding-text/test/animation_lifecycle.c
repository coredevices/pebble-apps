// Exercise the real watchface, including its update and timer callbacks, on a fake clock.
#include "pebble.h"
#include <stdio.h>
#include <string.h>

static unsigned allocations, destroys, live, scheduled, schedules, updates;
static unsigned fail_create, fail_duration, fail_implementation, fail_schedule;
static Animation *active;
static struct tm clock_now;
static void (*tick_handler)(struct tm *, TimeUnits);

Animation *animation_create(void) {
  if (fail_create) { --fail_create; return NULL; }
  Animation *a = calloc(1, sizeof(*a));
  assert(a);
  ++allocations; ++live;
  return a;
}
bool animation_set_duration(Animation *a, uint32_t duration) {
  assert(a && !a->scheduled && duration == ANIMATION_DURATION_INFINITE);
  if (fail_duration) { --fail_duration; return false; }
  return true;
}
bool animation_set_implementation(Animation *a, const AnimationImplementation *implementation) {
  assert(a && implementation && !a->scheduled);
  if (fail_implementation) { --fail_implementation; return false; }
  a->implementation = implementation;
  return true;
}
bool animation_schedule(Animation *a) {
  assert(a && a->implementation);
  if (fail_schedule) { --fail_schedule; return false; }
  // The documented SDK would restart an already scheduled animation; count that too.
  if (a->scheduled) animation_unschedule(a);
  a->scheduled = true;
  ++schedules; ++scheduled;
  active = a;
  assert(scheduled == 1);  // Multiple animations would both update the shared rows.
  return true;
}
bool animation_is_scheduled(Animation *a) { return a && a->scheduled; }
bool animation_unschedule(Animation *a) {
  if (!a || !a->scheduled) return false;
  a->scheduled = false; --scheduled;
  if (active == a) active = NULL;
  return true;
}
bool animation_destroy(Animation *a) {
  assert(a && !a->scheduled && live);
  ++destroys; --live; free(a);
  return true;
}
void tick_timer_service_subscribe(TimeUnits units, void (*handler)(struct tm *, TimeUnits)) {
  assert(units == MINUTE_UNIT && handler && !tick_handler);
  tick_handler = handler;
}
void tick_timer_service_unsubscribe(void) { tick_handler = NULL; }
static time_t fake_time(time_t *out) { if (out) *out = 0; return 0; }
static struct tm *fake_localtime(const time_t *t) { (void) t; return &clock_now; }

#define main sliding_text_app_main
#define time fake_time
#define localtime fake_localtime
#include "../src/sliding_text.c"
#undef main
#undef localtime
#undef time

static void set_clock(unsigned minute) {
  clock_now.tm_hour = (minute / 60) % 24;
  clock_now.tm_min = minute % 60;
}
static void tick(unsigned minute) {
  assert(tick_handler);
  set_clock(minute);
  tick_handler(&clock_now, MINUTE_UNIT);
}
static void frame(void) {
  assert(active && active->scheduled && active->implementation);
  Animation *a = active;
  ++updates;
  a->implementation->update(a, 0);
}
static void settle(unsigned minute) {
  unsigned frames = 0;
  while (active && frames++ < 120) frame();
  assert(!active && !scheduled && frames < 120);
  assert(s_data->last_hour == (int) ((minute / 60) % 24));
  assert(s_data->last_minute == (int) (minute % 60));
  char hour[32], one[32], two[32];
  hour_to_12h_word(clock_now.tm_hour, hour);
  minute_to_formal_words(clock_now.tm_min, one, two);
  const char *expected[] = {hour, one, two};
  for (size_t i = 0; i < ARRAY_LENGTH(s_data->rows); i++) {
    SlidingRow *row = &s_data->rows[i];
    assert(row->state == IN_FRAME);
    assert(row->label->layer.frame.origin.x == row->still_pos);
    assert(!strcmp(row->label->text, expected[i]));
  }
}
static void no_leak(void) {
  assert(!active && !scheduled && !live && allocations == destroys && !tick_handler);
}
static void long_run(void) {
  set_clock(0); handle_init(); settle(0);
  unsigned baseline_allocations = allocations;
  Animation *owned = s_data->animation;
  assert(owned && live == 1);
  // Seven days: normal clock ticks, including all hour/minute/day transitions.
  for (unsigned minute = 1; minute <= 7 * 24 * 60; minute++) {
    tick(minute);
    assert(s_data->animation == owned);
    unsigned starts = schedules;
    // Repeated timer notification while already scheduled does not restart it.
    tick(minute);
    assert(schedules == starts);
    frame();
    tick(minute);
    assert(schedules == starts);
    settle(minute);
    assert(live == 1 && allocations == baseline_allocations);
  }
  // A resynchronization to a different minute while the original animation is moving.
  tick(126); frame();
  unsigned starts = schedules;
  tick(523); frame();
  assert(schedules == starts && live == 1);
  settle(523);
  // Destroy while it is actively scheduled, before any further row update.
  tick(524); assert(active == owned);
  handle_deinit(); no_leak();
}
static void failure_recovery(unsigned *failure, bool allocated) {
  *failure = 1;
  set_clock(1); handle_init();
  assert(!active && !scheduled && live == (unsigned) allocated);
  tick(2); settle(2);
  assert(live == 1);
  handle_deinit(); no_leak();
}
int main(void) {
  long_run();
  failure_recovery(&fail_create, false);
  failure_recovery(&fail_duration, false);
  failure_recovery(&fail_implementation, false);
  failure_recovery(&fail_schedule, true);
  // An allocation failure followed by shutdown is safe even without a valid animation.
  fail_create = 1; set_clock(1); handle_init(); handle_deinit(); no_leak();
  printf("PASS: 10080 minute transitions; %u frame updates; %u allocations == %u destroys\n",
         updates, allocations, destroys);
  return 0;
}
