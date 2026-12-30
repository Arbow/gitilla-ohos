// Execute the bundled Rust worker off the UI thread. No shell is involved.
#include "napi/native_api.h"
#include <array>
#include <cerrno>
#include <chrono>
#include <memory>
#include <poll.h>
#include <signal.h>
#include <string>
#include <sys/socket.h>
#include <sys/wait.h>
#include <unistd.h>
struct Job {
  napi_async_work work{};
  napi_deferred promise{};
  std::array<std::string, 4> args;
  std::string answer;
  // A sync request may contain a once-only access token.
  ~Job() {
    volatile char *body = args[3].data();
    for (size_t i = 0; i < args[3].size(); ++i)
      body[i] = 0;
  }
};
std::string terminal(const std::array<std::string, 4> &args);
static std::string run(Job &job) {
  if (job.args[1].rfind("terminal_", 0) == 0) return terminal(job.args);
  constexpr char program[] = "/data/storage/el1/bundle/libs/arm64/libgraph.so";
  const char *argv[] = {program, job.args[0].c_str(), job.args[1].c_str(),
                        job.args[2].c_str(), nullptr};
  int fd[2];
  if (socketpair(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0, fd) != 0)
    return R"({"error":"IPC failed"})";
  pid_t pid = fork();
  if (pid == 0) {
    setpgid(0, 0);
    close(fd[0]);
    if (dup2(fd[1], 0) < 0 || dup2(fd[1], 1) < 0)
      _exit(125);
    close(fd[1]);
    execv(program, const_cast<char **>(argv));
    _exit(errno == EACCES ? 126 : 127);
  }
  close(fd[1]);
  if (pid < 0) {
    close(fd[0]);
    return R"({"error":"Cannot launch Git worker"})";
  }
  const auto &input = job.args[3];
  timeval timeout{3, 0};
  setsockopt(fd[0], SOL_SOCKET, SO_SNDTIMEO, &timeout, sizeof(timeout));
  for (size_t off = 0; off < input.size();) {
    auto n = send(fd[0], input.data() + off, input.size() - off, MSG_NOSIGNAL);
    if (n <= 0)
      break;
    off += n;
  }
  shutdown(fd[0], SHUT_WR);
  std::string output;
  char buf[32768];
  pollfd reader{fd[0], POLLIN, 0};
  auto until = std::chrono::steady_clock::now() + std::chrono::seconds(job.args[1] == "create" ? 1800 : job.args[1] == "network" ? 180 : 35);
  bool complete = false;
  while (output.size() < 24 * 1024 * 1024) {
    auto remain = std::chrono::duration_cast<std::chrono::milliseconds>(
                      until - std::chrono::steady_clock::now())
                      .count();
    if (remain <= 0)
      break;
    int polled = poll(&reader, 1, remain);
    if (polled < 0 && errno == EINTR)
      continue;
    if (polled <= 0)
      break;
    auto n = read(fd[0], buf, sizeof(buf));
    if (n < 0 && errno == EINTR)
      continue;
    if (n <= 0) {
      complete = n == 0;
      break;
    }
    output.append(buf, n);
  }
  close(fd[0]);
  if (!complete) {
    kill(-pid, SIGKILL);
    kill(pid, SIGKILL);
  }
  int status = 0;
  while (waitpid(pid, &status, 0) < 0 && errno == EINTR) {
  }
  if (!complete)
    return R"({"error":"请求超时或结果过大，请刷新并检查仓库状态"})";
  if (output.empty())
    return "{\"error\":\"Git worker failed (" + std::to_string(status) + ")\"}";
  return output;
}
static napi_value request(napi_env env, napi_callback_info info) {
  size_t count = 4;
  napi_value args[4], name, promise;
  napi_get_cb_info(env, info, &count, args, nullptr, nullptr);
  auto job = std::make_unique<Job>();
  for (size_t i = 0; i < 4; i++) {
    size_t len = 0;
    if (count != 4 ||
        napi_get_value_string_utf8(env, args[i], nullptr, 0, &len) != napi_ok ||
        len > (i == 3 ? 24 * 1024 * 1024 : 131072)) {
      napi_throw_error(env, nullptr, "Invalid request");
      return nullptr;
    }
    job->args[i].resize(len);
    napi_get_value_string_utf8(env, args[i], job->args[i].data(), len + 1,
                               &len);
  }
  napi_create_promise(env, &job->promise, &promise);
  napi_create_string_utf8(env, "GitRead", NAPI_AUTO_LENGTH, &name);
  auto execute = [](napi_env, void *ptr) {
    auto *job = static_cast<Job *>(ptr);
    job->answer = run(*job);
  };
  auto done = [](napi_env e, napi_status, void *ptr) {
    std::unique_ptr<Job> job(static_cast<Job *>(ptr));
    napi_value ret;
    napi_create_string_utf8(e, job->answer.data(), job->answer.size(), &ret);
    napi_resolve_deferred(e, job->promise, ret);
    napi_delete_async_work(e, job->work);
  };
  if (napi_create_async_work(env, nullptr, name, execute, done, job.get(),
                             &job->work) != napi_ok ||
      napi_queue_async_work(env, job->work) != napi_ok) {
    if (job->work)
      napi_delete_async_work(env, job->work);
    napi_throw_error(env, nullptr, "Cannot schedule Git worker");
    return nullptr;
  }
  job.release();
  return promise;
}
static napi_value Init(napi_env e, napi_value exports) {
  napi_property_descriptor prop = {"request", nullptr, request,      nullptr,
                                   nullptr,   nullptr, napi_default, nullptr};
  napi_define_properties(e, exports, 1, &prop);
  return exports;
}
static napi_module entryModule = {
    .nm_version = 1, .nm_register_func = Init, .nm_modname = "entry"};
extern "C" __attribute__((constructor)) void RegisterEntryModule() {
  napi_module_register(&entryModule);
}
