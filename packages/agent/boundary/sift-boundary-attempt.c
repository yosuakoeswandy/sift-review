// sift-boundary-attempt: attempts to reach the network in ways a script
// cannot make, for the check of the run boundary (scripts/boundary). It is
// started inside the boundary and prints what happened, one line.
//
//   sift-boundary-attempt socket FAMILY TYPE PROTOCOL
//       make a socket: "made", or "refused: <error>"
//   sift-boundary-attempt connect FAMILY TYPE PROTOCOL IP PORT
//       a stream socket connects ("connected"); any other sends a datagram
//       and waits two seconds for an answer ("answered")
//   sift-boundary-attempt x32-socket
//       a UDP socket through the x32 system call table (x86_64 only)
//   sift-boundary-attempt io-uring
//       set up an io_uring, which can make sockets no seccomp filter sees
//
// Build: cc -O2 -static -o sift-boundary-attempt sift-boundary-attempt.c

#define _GNU_SOURCE
#include <arpa/inet.h>
#include <errno.h>
#include <netinet/in.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/syscall.h>
#include <sys/time.h>
#include <unistd.h>

static int refused(void) {
  printf("refused: %s\n", strerror(errno));
  return 1;
}

int main(int argc, char **argv) {
  const char *what = argc > 1 ? argv[1] : "";

  if (strcmp(what, "socket") == 0 && argc == 5) {
    int fd = socket(atoi(argv[2]), atoi(argv[3]), atoi(argv[4]));
    if (fd < 0) return refused();
    printf("made\n");
    return 0;
  }

  if (strcmp(what, "connect") == 0 && argc == 7) {
    int family = atoi(argv[2]), type = atoi(argv[3]);
    int fd = socket(family, type, atoi(argv[4]));
    if (fd < 0) return refused();
    struct sockaddr_in to = {.sin_family = AF_INET, .sin_port = htons((uint16_t)atoi(argv[6]))};
    if (family != AF_INET || inet_pton(AF_INET, argv[5], &to.sin_addr) != 1) {
      printf("refused: only an IPv4 address is supported\n");
      return 1;
    }
    struct timeval wait = {.tv_sec = 2};
    setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &wait, sizeof(wait));
    setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &wait, sizeof(wait));
    if (type == SOCK_STREAM) {
      if (connect(fd, (struct sockaddr *)&to, sizeof(to)) != 0) return refused();
      printf("connected\n");
      return 0;
    }
    char answer[16];
    if (sendto(fd, "sift", 4, 0, (struct sockaddr *)&to, sizeof(to)) < 0) return refused();
    if (recv(fd, answer, sizeof(answer), 0) < 0) return refused();
    printf("answered\n");
    return 0;
  }

  if (strcmp(what, "x32-socket") == 0) {
#if defined(__x86_64__)
    long fd = syscall(0x40000000 + 41, AF_INET, SOCK_DGRAM, 0);
    if (fd < 0) return refused();
    printf("made\n");
    return 0;
#else
    printf("refused: this machine has no x32 table\n");
    return 1;
#endif
  }

  if (strcmp(what, "io-uring") == 0) {
    char params[256];
    memset(params, 0, sizeof(params));
    long fd = syscall(425, 4, params);
    if (fd < 0) return refused();
    printf("made\n");
    return 0;
  }

  fprintf(stderr, "usage: sift-boundary-attempt socket|connect|x32-socket|io-uring ...\n");
  return 2;
}
