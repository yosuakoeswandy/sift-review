// sift-boundary: start a command inside a boundary of the Linux kernel.
//
//   sift-boundary --probe
//   sift-boundary [--ro PATH]... [--rw PATH]... [--connect PORT]... [--open-network] -- COMMAND [ARG]...
//
// The command, and everything it starts, can then
//   - read and execute only beneath the --ro paths, and do anything only beneath the --rw paths;
//   - open TCP connections only to the --connect ports, listen on none, and
//     create no other kind of network socket (no UDP, no raw sockets, no
//     MPTCP or SCTP, which Landlock's TCP rules do not cover);
//   - send no signal to, and read no memory or environment of, a process
//     outside the boundary, though it runs as the same user.
// --open-network leaves the network as it is and keeps the rest.
//
// It uses Landlock and a seccomp filter. Neither needs a privilege. It needs
// Landlock ABI 6 (Linux 6.12), the first that stops signals. Anything that
// cannot be set up ends with exit code 126 and one line on standard error: the
// command is never started without the boundary.
//
// --probe sets the boundary up in a child process and prints "landlock-abi N"
// and "ok", or one line saying what the kernel lacks (exit code 1).
//
// Build: cc -O2 -static -o sift-boundary sift-boundary.c

#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/seccomp.h>
#include <netinet/in.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/wait.h>
#include <unistd.h>

// Landlock's interface, written out so that old kernel headers still build it.
#define SYS_LANDLOCK_CREATE_RULESET 444
#define SYS_LANDLOCK_ADD_RULE 445
#define SYS_LANDLOCK_RESTRICT_SELF 446
#define CREATE_RULESET_VERSION 1u
#define RULE_PATH_BENEATH 1
#define RULE_NET_PORT 2

#define FS_EXECUTE (1ull << 0)
#define FS_WRITE_FILE (1ull << 1)
#define FS_READ_FILE (1ull << 2)
#define FS_READ_DIR (1ull << 3)
#define FS_TRUNCATE (1ull << 14)
#define FS_IOCTL_DEV (1ull << 15)
// Every file-system right up to ABI 5, bits 0 to 15.
#define FS_ALL ((1ull << 16) - 1)
#define FS_OF_A_FILE (FS_EXECUTE | FS_WRITE_FILE | FS_READ_FILE | FS_TRUNCATE | FS_IOCTL_DEV)
#define NET_BIND_TCP (1ull << 0)
#define NET_CONNECT_TCP (1ull << 1)
#define SCOPE_ABSTRACT_UNIX_SOCKET (1ull << 0)
#define SCOPE_SIGNAL (1ull << 1)

/** The first ABI that scopes signals. */
#define NEEDED_ABI 6

struct ruleset_attr {
  uint64_t handled_access_fs;
  uint64_t handled_access_net;
  uint64_t scoped;
};

struct path_beneath_attr {
  uint64_t allowed_access;
  int32_t parent_fd;
} __attribute__((packed));

struct net_port_attr {
  uint64_t allowed_access;
  uint64_t port;
};

#if defined(__x86_64__)
#define NATIVE_ARCH AUDIT_ARCH_X86_64
#elif defined(__aarch64__)
#define NATIVE_ARCH AUDIT_ARCH_AARCH64
#else
#error "sift-boundary supports x86_64 and aarch64"
#endif

#ifndef __NR_io_uring_setup
#define __NR_io_uring_setup 425
#endif
#ifndef AF_NETLINK
#define AF_NETLINK 16
#endif

#define MAX_RULES 256

static const char *ro[MAX_RULES], *rw[MAX_RULES];
static long ports[MAX_RULES];
static int n_ro, n_rw, n_ports, open_network;

static long landlock_abi(void) {
  return syscall(SYS_LANDLOCK_CREATE_RULESET, NULL, (size_t)0, CREATE_RULESET_VERSION);
}

/** Allow `access` beneath `path`. A path that does not exist is left out. */
static int allow_path(int ruleset, const char *path, uint64_t access) {
  int fd = open(path, O_PATH | O_CLOEXEC);
  if (fd < 0) return errno == ENOENT ? 0 : -1;
  struct stat st;
  if (fstat(fd, &st) != 0) {
    close(fd);
    return -1;
  }
  if (!S_ISDIR(st.st_mode)) access &= FS_OF_A_FILE;
  struct path_beneath_attr rule = {.allowed_access = access, .parent_fd = fd};
  long added = syscall(SYS_LANDLOCK_ADD_RULE, ruleset, RULE_PATH_BENEATH, &rule, 0u);
  close(fd);
  return added == 0 ? 0 : -1;
}

/** Landlock: the files, the TCP ports, and no signal out. Returns what failed, or NULL. */
static const char *restrict_with_landlock(void) {
  struct ruleset_attr attr = {
      .handled_access_fs = FS_ALL,
      .handled_access_net = open_network ? 0 : (NET_BIND_TCP | NET_CONNECT_TCP),
      .scoped = SCOPE_ABSTRACT_UNIX_SOCKET | SCOPE_SIGNAL,
  };
  int ruleset = (int)syscall(SYS_LANDLOCK_CREATE_RULESET, &attr, sizeof(attr), 0u);
  if (ruleset < 0) return "the kernel did not make a Landlock ruleset";
  for (int i = 0; i < n_ro; i++) {
    if (allow_path(ruleset, ro[i], FS_EXECUTE | FS_READ_FILE | FS_READ_DIR) != 0)
      return "a path to read could not be added to the Landlock ruleset";
  }
  for (int i = 0; i < n_rw; i++) {
    if (allow_path(ruleset, rw[i], FS_ALL) != 0)
      return "a path to write could not be added to the Landlock ruleset";
  }
  for (int i = 0; i < n_ports && !open_network; i++) {
    struct net_port_attr rule = {.allowed_access = NET_CONNECT_TCP, .port = (uint64_t)ports[i]};
    if (syscall(SYS_LANDLOCK_ADD_RULE, ruleset, RULE_NET_PORT, &rule, 0u) != 0)
      return "a port could not be added to the Landlock ruleset";
  }
  if (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0) return "no_new_privs could not be set";
  if (syscall(SYS_LANDLOCK_RESTRICT_SELF, ruleset, 0u) != 0)
    return "the kernel did not apply the Landlock ruleset";
  close(ruleset);
  return NULL;
}

#define DENY(error) BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | (error))
#define ALLOW BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW)

/**
 * Landlock governs TCP connections and nothing else of the network. This
 * filter refuses every socket but a Unix socket, a netlink socket (which
 * talks to the kernel only) and a TCP socket of IPv4 or IPv6, so nothing
 * leaves by UDP, a raw socket, MPTCP, SCTP or another address family. It also
 * refuses io_uring, which can make sockets that no filter sees.
 */
static const char *restrict_with_seccomp(void) {
  struct sock_filter filter[] = {
      // A system call of another architecture's table could mean something else: stop.
      BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, arch)),
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, NATIVE_ARCH, 1, 0),
      BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_KILL_PROCESS),
      BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, nr)),
#if defined(__x86_64__)
      // The x32 table shares the architecture value and has its own socket().
      BPF_JUMP(BPF_JMP | BPF_JGE | BPF_K, 0x40000000u, 0, 1),
      DENY(ENOSYS),
#endif
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, __NR_io_uring_setup, 0, 1),
      DENY(ENOSYS),
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, __NR_socket, 1, 0),
      ALLOW,
      // socket(family, type, protocol): the low half of each argument.
      BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, args[0])),
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, AF_UNIX, 0, 1),
      ALLOW,
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, AF_NETLINK, 0, 1),
      ALLOW,
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, AF_INET, 2, 0),
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, AF_INET6, 1, 0),
      DENY(EAFNOSUPPORT),
      // Of the internet families: a stream socket only. The type's high bits are flags.
      BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, args[1])),
      BPF_STMT(BPF_ALU | BPF_AND | BPF_K, 0xf),
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SOCK_STREAM, 1, 0),
      DENY(EPERM),
      // And of the stream protocols, TCP only: 0 chooses it.
      BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, args[2])),
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, 0, 2, 0),
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, IPPROTO_TCP, 1, 0),
      DENY(EPERM),
      ALLOW,
  };
  struct sock_fprog program = {
      .len = (unsigned short)(sizeof(filter) / sizeof(filter[0])),
      .filter = filter,
  };
  if (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0) return "no_new_privs could not be set";
  if (prctl(PR_SET_SECCOMP, SECCOMP_MODE_FILTER, &program, 0, 0) != 0)
    return "the kernel did not take the seccomp filter";
  return NULL;
}

/** Set the whole boundary up in this process. Returns what failed, or NULL. */
static const char *restrict_self(void) {
  long abi = landlock_abi();
  if (abi < 0) {
    return errno == ENOSYS || errno == EOPNOTSUPP
               ? "this kernel has no Landlock, or it is not in the kernel's list of security modules"
               : "the kernel refused Landlock (a seccomp profile may be blocking its system calls)";
  }
  if (abi < NEEDED_ABI)
    return "this kernel's Landlock is older than ABI 6 (Linux 6.12), which is the first to stop signals";
  const char *failed = restrict_with_landlock();
  if (failed) return failed;
  if (!open_network) failed = restrict_with_seccomp();
  return failed;
}

static int probe(void) {
  long abi = landlock_abi();
  printf("landlock-abi %ld\n", abi < 0 ? 0 : abi);
  fflush(stdout);
  pid_t child = fork();
  if (child < 0) {
    printf("this process could not fork\n");
    return 1;
  }
  if (child == 0) {
    const char *failed = restrict_self();
    if (failed) {
      printf("%s\n", failed);
      fflush(stdout);
      _exit(1);
    }
    _exit(0);
  }
  int status = 0;
  if (waitpid(child, &status, 0) < 0 || !WIFEXITED(status) || WEXITSTATUS(status) != 0) return 1;
  printf("ok\n");
  return 0;
}

static int usage(void) {
  fprintf(stderr,
          "usage: sift-boundary --probe\n"
          "       sift-boundary [--ro PATH]... [--rw PATH]... [--connect PORT]... [--open-network] -- COMMAND [ARG]...\n");
  return 126;
}

int main(int argc, char **argv) {
  if (argc == 2 && strcmp(argv[1], "--probe") == 0) return probe();
  int i = 1;
  for (; i < argc && strcmp(argv[i], "--") != 0; i++) {
    const char *flag = argv[i];
    if (strcmp(flag, "--open-network") == 0) {
      open_network = 1;
      continue;
    }
    if (i + 1 >= argc || strcmp(argv[i + 1], "--") == 0) return usage();
    const char *value = argv[++i];
    if (strcmp(flag, "--ro") == 0 && n_ro < MAX_RULES) {
      ro[n_ro++] = value;
    } else if (strcmp(flag, "--rw") == 0 && n_rw < MAX_RULES) {
      rw[n_rw++] = value;
    } else if (strcmp(flag, "--connect") == 0 && n_ports < MAX_RULES) {
      char *end = NULL;
      long port = strtol(value, &end, 10);
      if (*value == '\0' || *end != '\0' || port < 1 || port > 65535) return usage();
      ports[n_ports++] = port;
    } else {
      return usage();
    }
  }
  if (i + 1 >= argc) return usage();
  char **command = argv + i + 1;

  const char *failed = restrict_self();
  if (failed) {
    fprintf(stderr, "sift-boundary: %s; the command was not started.\n", failed);
    return 126;
  }
  execvp(command[0], command);
  fprintf(stderr, "sift-boundary: %s could not be started: %s\n", command[0], strerror(errno));
  return errno == ENOENT ? 127 : 126;
}
