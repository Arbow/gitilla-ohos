// Interactive sessions live in the app process, never in a short-lived Rust
// worker. The ArkTS host checks the repository before open and binds handles to
// it.
#include <array>
#include <cerrno>
#include <chrono>
#include <cstring>
#include <fcntl.h>
#include <map>
#include <mutex>
#include <poll.h>
#include <signal.h>
#include <sstream>
#include <string>
#include <sys/ioctl.h>
#include <sys/prctl.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <termios.h>
#include <unistd.h>
namespace {
constexpr char bin[] = "/data/storage/el1/bundle/libs/arm64";
constexpr char shell[] = "/data/storage/el1/bundle/libs/arm64/libshell.so";
struct Session {
  std::string path;
  int fd;
  pid_t pid;
  bool pty;
};
std::map<int, Session> sessions;
std::mutex guard;
int nextId = 0;
void finish(Session &s) {
  close(s.fd);
  if (waitpid(s.pid, nullptr, WNOHANG) == 0) {
    kill(-s.pid, SIGHUP);
    kill(s.pid, SIGHUP);
    for (int i = 0; i < 15; i++) {
      if (waitpid(s.pid, nullptr, WNOHANG) == s.pid)
        return;
      usleep(10000);
    }
    kill(-s.pid, SIGKILL);
    kill(s.pid, SIGKILL);
    while (waitpid(s.pid, nullptr, 0) < 0 && errno == EINTR) {
    }
  }
}
void resize(int fd, int rows, int cols) {
  winsize ws{};
  ws.ws_row = rows;
  ws.ws_col = cols;
  ioctl(fd, TIOCSWINSZ, &ws);
}
std::string start(const std::string &root, const std::string &home, int rows,
                  int cols) {
  if (sessions.size() >= 32)
    return R"({"error":"Terminal limit reached"})";
  int fd[2] = {-1, -1};
  fd[0] = posix_openpt(O_RDWR | O_NOCTTY | O_CLOEXEC);
  if (fd[0] >= 0 && grantpt(fd[0]) == 0 && unlockpt(fd[0]) == 0) {
    const char *name = ptsname(fd[0]);
    if (name)
      fd[1] = open(name, O_RDWR | O_NOCTTY | O_CLOEXEC);
  }
  const bool pty = fd[1] >= 0;
  if (!pty) {
    if (fd[0] >= 0)
      close(fd[0]);
    if (socketpair(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0, fd) < 0)
      return R"({"error":"Terminal I/O unavailable"})";
  } else
    resize(fd[0], rows, cols);
  std::string vars[] = {
      "PATH=" + std::string(bin) + ":/system/bin:/bin",
      "HOME=" + home,
      "TMPDIR=" + home,
      "HISTFILE=/dev/null",
      "INPUTRC=/dev/null",
      "LANG=C.UTF-8",
      "TERM=xterm-256color",
      "PS1=gitilla \\W $ ",
      "COLUMNS=" + std::to_string(cols),
      "LINES=" + std::to_string(rows),
      "GIT_EXEC_PATH=" + std::string(bin),
      "GIT_CONFIG_NOSYSTEM=1",
      "GIT_CONFIG_COUNT=1",
      "GIT_CONFIG_KEY_0=safe.directory",
      "GIT_CONFIG_VALUE_0=" + root,
      "GIT_PAGER=cat",
      "BASH_FUNC_git%%=() { /data/storage/el1/bundle/libs/arm64/libgit.so "
      "\"$@\"; }"};
  char *env[sizeof(vars) / sizeof(vars[0]) + 1] = {};
  size_t i = 0;
  for (auto &v : vars)
    env[i++] = v.data();
  auto parent = getpid();
  pid_t pid = fork();
  if (pid == 0) {
    close(fd[0]);
    prctl(PR_SET_PDEATHSIG, SIGHUP);
    if (getppid() != parent || setsid() < 0 || chdir(root.c_str()) < 0)
      _exit(125);
    if (pty)
      ioctl(fd[1], TIOCSCTTY, 0);
    for (int k = 0; k < 3; ++k)
      if (dup2(fd[1], k) < 0)
        _exit(125);
    if (fd[1] > 2)
      close(fd[1]);
    signal(SIGPIPE, SIG_DFL);
    signal(SIGINT, SIG_DFL);
    signal(SIGHUP, SIG_DFL);
    const char *argv[] = {"bash", "--noprofile", "--norc", "-i", nullptr};
    execve(shell, const_cast<char **>(argv), env);
    const char err[] = "Cannot start bundled Bash\r\n";
    (void)write(2, err, sizeof(err) - 1);
    _exit(126);
  }
  close(fd[1]);
  if (pid < 0) {
    close(fd[0]);
    return R"({"error":"Cannot launch terminal"})";
  }
  fcntl(fd[0], F_SETFL, fcntl(fd[0], F_GETFL) | O_NONBLOCK);
  const int id = ++nextId;
  sessions.emplace(id, Session{root, fd[0], pid, pty});
  return "{\"data\":{\"id\":" + std::to_string(id) +
         ",\"pty\":" + (pty ? "true" : "false") + "}}";
}
} // namespace
std::string terminal(const std::array<std::string, 4> &args) {
  const auto &root = args[0], &body = args[3];
  std::istringstream input(args[1]);
  std::string action;
  int id = 0, cols = 0, rows = 0;
  input >> action >> id >> cols >> rows;
  if (cols < 1 || cols > 4096 || rows < 1 || rows > 4096)
    return R"({"error":"Invalid terminal size"})";
  std::lock_guard<std::mutex> lock(guard);
  if (action == "terminal_open")
    return start(root, args[2], rows, cols);
  if (action == "terminal_shutdown") {
    for (auto &item : sessions)
      finish(item.second);
    sessions.clear();
    return R"({"data":true})";
  }
  auto it = sessions.find(id);
  if (it == sessions.end())
    return R"({"data":null})";
  Session &s = it->second;
  if (root != s.path)
    return R"({"error":"Terminal belongs to another workspace"})";
  if (action == "terminal_close") {
    finish(s);
    sessions.erase(it);
  } else if (action == "terminal_resize") {
    if (s.pty)
      resize(s.fd, rows, cols);
  } else if (action == "terminal_write") {
    if (body.size() > 32768)
      return R"({"error":"Input too long"})";
    if (!s.pty && body == "\x03") {
      kill(-s.pid, SIGINT);
      return R"({"data":true})";
    }
    size_t off = 0;
    while (off < body.size()) {
      auto n = s.pty ? write(s.fd, body.data() + off, body.size() - off)
                     : send(s.fd, body.data() + off, body.size() - off,
                            MSG_NOSIGNAL);
      if (n < 0 && errno == EINTR)
        continue;
      if (n <= 0)
        return R"({"error":"Terminal input unavailable"})";
      off += n;
    }
  } else if (action == "terminal_read") {
    unsigned char data[8192];
    auto n = read(s.fd, data, sizeof(data));
    if (n < 0 && (errno == EAGAIN || errno == EINTR))
      return R"({"data":[]})";
    if (n <= 0) {
      finish(s);
      sessions.erase(it);
      return R"({"data":null})";
    }
    std::string out = "{\"data\":[";
    for (int k = 0; k < n; k++) {
      if (k)
        out += ',';
      out += std::to_string(data[k]);
    }
    return out + "]}";
  } else
    return R"({"error":"Invalid terminal request"})";
  return R"({"data":true})";
}
