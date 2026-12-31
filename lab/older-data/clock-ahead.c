/* Loaded into a published self-host image by make.ts: its calendar clock runs DAYS_AHEAD days ahead,
   and the clocks its timers wait on stay as they are. */
#define _GNU_SOURCE
#include <sys/syscall.h>
#include <sys/time.h>
#include <time.h>
#include <unistd.h>

#define AHEAD ((time_t)DAYS_AHEAD * 24 * 60 * 60)

int clock_gettime(clockid_t clock, struct timespec *now) {
  int failed = syscall(SYS_clock_gettime, clock, now);
  if (failed == 0 && (clock == CLOCK_REALTIME || clock == CLOCK_REALTIME_COARSE)) now->tv_sec += AHEAD;
  return failed;
}

int gettimeofday(struct timeval *restrict now, void *restrict zone) {
  int failed = syscall(SYS_gettimeofday, now, zone);
  if (failed == 0 && now != 0) now->tv_sec += AHEAD;
  return failed;
}

time_t time(time_t *copy) {
  struct timespec now;
  clock_gettime(CLOCK_REALTIME, &now);
  if (copy != 0) *copy = now.tv_sec;
  return now.tv_sec;
}
