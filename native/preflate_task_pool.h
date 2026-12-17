// single-threaded stand-in for the WebAssembly build
#ifndef TASK_POOL_H
#define TASK_POOL_H
#include <cstddef>
#include <utility>
template<class T> struct pf_future { T v; T get() { return std::move(v); } };
class TaskPool {
public:
  template<class F> auto addTask(F&& f) -> pf_future<decltype(f())> { return pf_future<decltype(f())>{f()}; }
  size_t extraThreadCount() const { return 0; }
};
extern TaskPool globalTaskPool;
#endif
