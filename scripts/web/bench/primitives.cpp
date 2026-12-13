#include <chrono>
#include <cstdio>
#include <mutex>
#include <atomic>
#include <thread>
#include <vector>
#include <cstdlib>
#include <cmath>
#include <unistd.h>
#include <sys/syscall.h>
#include <condition_variable>
using clk = std::chrono::steady_clock;
template <class F> void bench(const char* name, long n, F f) {
  auto t0 = clk::now(); for (long i = 0; i < n; ++i) f(i);
  double ns = std::chrono::duration<double, std::nano>(clk::now() - t0).count() / n;
  printf("%-28s %10.1f ns/op\n", name, ns);
}
int main() {
  volatile long sink = 0; std::mutex m; std::atomic<long> a{0};
  bench("steady_clock::now", 200000, [&](long){ sink += clk::now().time_since_epoch().count(); });
  bench("system_clock::now", 200000, [&](long){ sink += std::chrono::system_clock::now().time_since_epoch().count(); });
  bench("getpid syscall", 100000, [&](long){ sink += syscall(SYS_getpid); });
  bench("mutex lock/unlock", 2000000, [&](long){ m.lock(); m.unlock(); });
  bench("atomic fetch_add", 2000000, [&](long){ a.fetch_add(1); });
  bench("malloc/free 64B", 1000000, [&](long i){ void* p = malloc(64 + (i & 7)); sink += (long)p; free(p); });
  bench("vector<double> 100 alloc", 200000, [&](long){ std::vector<double> v(100); sink += v.size(); });
  double x = 1.0001;
  bench("double mul/add/sqrt", 5000000, [&](long i){ x = std::sqrt(x * 1.0000001 + 1e-9 * i); });
  bench("double sin/cos", 2000000, [&](long i){ x = std::sin(x) + std::cos(x * 0.5); });
  bench("thread create/join", 200, [&](long){ std::thread t([]{}); t.join(); });
  std::condition_variable cv; bool ready = false; long rounds = 20000; long cnt = 0;
  std::thread pong([&]{ for (long i = 0; i < rounds; ++i) { std::unique_lock<std::mutex> l(m); cv.wait(l, [&]{ return ready; }); ready = false; cv.notify_one(); } });
  bench("condvar ping-pong", rounds, [&](long){ std::unique_lock<std::mutex> l(m); ready = true; cv.notify_one(); cv.wait(l, [&]{ return !ready; }); ++cnt; });
  pong.join();
  printf("sink %ld %f\n", (long)sink, x);
}
