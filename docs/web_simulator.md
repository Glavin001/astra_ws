# astra_ws in the browser (unkernel)

The goal is a web page that runs this workspace's own code, unchanged, with a simulator, in real time, with no local ROS 2 install.
This document records what runs today, what was measured, and the resulting plan.

## What runs today

- `scripts/web/build-image.sh` builds an arm64 Ubuntu 22.04 + ROS 2 Humble image from `web/image/Dockerfile`.
  - It includes Nav2, ros_gz, Gazebo Fortress and foxglove_bridge.
  - The workspace is built with colcon.
  - It packs the result as an unkernel erofs distro of about 1.4 GB, compressed with lz4hc and read lazily.
  - The build uses no files from the host beyond the repository, and the proxy CA is passed only as a BuildKit secret.
- `scripts/web/build-site.sh` builds the static site in `web/dist`. `scripts/web/serve.mjs` serves it with the cross-origin isolation headers the page needs.
- The page (`web/app`) boots the image in the tab, on 4 vCPUs by default, in about 2 s, then:
  - opens a terminal: a login shell as `user` with ROS sourced, where `ros2 pkg list` shows 279 packages;
  - offers preset buttons that run the project's own launch files, from `web/project.json`;
  - embeds the Lichtblick visualizer, connected to `foxglove_bridge` running in the guest. `ws://guest:PORT` is served by an in-page socket over `vm.connect()`, with no server anywhere. `web/app/src/lichtblick-shim.ts` handles Lichtblick's worker-based WebSocket.
  - Checked in headless Chromium: the bridge starts, Lichtblick connects, `/rosout` shows in its log panel, and teleop advertises `/cmd_vel`.
- `scripts/web/vm-run.mjs` boots the same image headless under Node, for benchmarks and CI.
- Gazebo runs headless with no GUI process. `web/image/patches/gz-headless.sh` makes `ign gazebo` behave as `-s --headless-rendering` when `ROSWEB_GZ_HEADLESS=1`. That is a change to Gazebo's launcher in the image, not to any workspace file.

## Measurements

Hardware: 4-core x86-64 host, Node 24.24, unkernel 0.3.0, guest with 4 vCPUs.
"Native" is the same workspace in an amd64 Docker container on the same host.

| What | Native | unkernel guest | Ratio |
| --- | --- | --- | --- |
| `steady_clock::now()` | 28 ns | 354 ns | 13x |
| mutex lock+unlock | 4 ns | 85 ns | 21x |
| malloc+free 64 B | 8.5 ns | 216 ns | 25x |
| `std::vector<double>(100)` | 31 ns | 749 ns | 24x |
| sin+cos | 19 ns | 302 ns | 16x |
| scalar mul/add/sqrt | 9.4 ns | 20 ns | 2x |
| Gazebo step, `nav_test.sdf`, CPU per step | 0.42 ms | about 9 ms | about 20x |
| Gazebo alone, 1 ms step (as the world file says) | RTF 0.92 | RTF 0.11 | |
| Gazebo alone, 10 ms step (`set_physics` at runtime) | | RTF 0.94, one full vCPU | |
| One idle node with `use_sim_time`, per `/clock` message | 140 us CPU | about 1.9 ms CPU | about 13x |
| Full `nav2.launch.py`, 1 ms step | RTF 0.80-0.94, goal (2,0) reached in 9.4 s | RTF 0.02; Nav2 bond timeouts, controller shut down | |
| Full `nav2.launch.py`, 10 ms step, no lidar | | RTF 0.33; all 4 vCPUs busy; each Nav2 process at 20-35% | |

How these were measured:
- The primitives come from `scripts/web/bench/primitives.cpp`.
- The Gazebo step figures come from `gz-step.sh`, and the per-node clock cost from `clock-cost.sh`.
- RTF is `/clock` against wall time (`rtf.py`), and the navigation goal comes from `nav_goal.py`.
- unkernel's own notes (`.agents/a64/performance.md`) put the guest at about 180 million guest instructions per second per vCPU, which matches the roughly 20x above for call-heavy C++.

What the numbers mean:

1. **Emulated C++ runs about 20x slower than native.** That holds for C++ that allocates, locks and calls through pointers, which is most of Gazebo and ROS 2. The JIT is already heavily tuned (unkernel documents many rejected optimisations), so this is the floor.
2. **Gazebo's cost is per step, not per simulated second.** Each step costs about 9 ms, so the world's 1 ms step can never be real time in the guest. A 10 ms step, set through Gazebo's own `set_physics` service, brings Gazebo alone to RTF 0.94 on one whole vCPU.
3. **The ROS graph is as much the problem as the simulator.**
   - Every node with `use_sim_time` pays about 140 us natively per `/clock` message. That is spread over kernel context switches, FastDDS and rclcpp, with no single hot spot.
   - In the guest that becomes about 1.9 ms per message per node.
   - Nav2's 13 processes at a 100 Hz clock fill 4 vCPUs before they plan anything. CycloneDDS was no better than FastDDS.
   - A faster simulator alone would not make astra_ws real time.
4. **Lidar rendering has no fast path in the guest.**
   - Gazebo's `gpu_lidar` renders with ogre2, which needs OpenGL 3.3 core.
   - unkernel's browser GL (virgl on WebGL2) offers GL 2.1 and GLES 3.0.
   - The ogre1 engine (`--render-engine-server ogre`, which does override the world file) needs an X11 window when headless.
   - So in the guest the lidar can only use llvmpipe, which is software rendering inside the emulator and far too slow.

## Determination

Emulating the project's native binaries is faithful, and it is how everything above runs. On a 4-core machine it is not real time: the ceiling is about 0.3x for this Nav2 stack, and more host cores raise it roughly linearly. Real time needs the processes that do the work to run as **wasm compiled from their own source**, at near-native speed, while everything else stays as it is.

The plan keeps unkernel as the operating system:

- **The workspace stays a Linux workspace.** Launch files, parameters, the `ros2` CLI, Python nodes and light C++ nodes run in the guest exactly as they do on a desktop. The launch files decide what runs, and nothing is rewritten per project.
- **Heavy executables are built a second time, from the same source, as `wasm32-wasi` programs.** These are the Nav2 servers, the Gazebo server and the bridge.
  - The image installs them in place of the arm64 binaries, at the same paths.
  - When the launch system execs one, Linux hands it to unkernel's `kwwasi` through binfmt_misc. kwwasi then runs it on the browser's wasm engine as a guest process, with its threads, its files and its sockets, at host speed.
  - This is the "precompile the known heavy parts" step. It is done once per ROS distro plus once per workspace build, by the same colcon build with a wasm toolchain file.
- **Pieces this needs, in order:**
  1. Socket calls in kwwasi: `socket`, `bind`, `connect`, `sendto`/`recvfrom`, multicast options. Today kwwasi has only inherited and pre-listening sockets. This is a change to unkernel and is meant for upstream.
  2. The ROS 2 core built for `wasm32-wasi-threads` with C++ exceptions: rcutils, rcl, rclcpp, CycloneDDS or FastDDS, typesupport and the message packages. The parts loaded with `dlopen` (the rmw, typesupport, pluginlib plugins) are resolved through a link-time registry, a one-time change to the core, not to projects.
     - Milestone: a wasm `talker` and an emulated `listener` exchange messages.
     - Then measure the per-message cost.
  3. Nav2's servers and their plugins in wasm. Measure the full astra_ws Nav2 stack's RTF.
  4. The Gazebo server (gz-sim 6, gz-physics with DART, sdformat, gz-transport) in wasm. The lidar needs a render path that WebGL2 can serve. That is either gz-rendering's ogre1 engine on GLES or a raycast lidar behind gz-sensors' interface. This is the least certain part, and it is solved once for every Gazebo project.
- **Until then, the page runs everything emulated.** It does so at a 10 ms physics step, set at runtime through Gazebo's `set_physics` service, which is slower than real time but complete and faithful.

### Alternatives considered

- **Run the simulator in the page instead of the guest (MuJoCo wasm or a Gazebo Emscripten port).** It does not help on its own: point 3 above shows the ROS graph saturates the guest even with the simulator free.
- **ROS2WASM** ([arXiv 2409.09941](https://arxiv.org/abs/2409.09941)) runs rclcpp and rclpy nodes in browser workers with its own rmw. It has no Nav2, Gazebo or launch support, nodes are not Linux processes, so launch files and the CLI cannot drive them, and messages go as YAML through the page's main thread. It is useful as a reference for which packages build with Emscripten.
- **Tuned ROS core libraries inside the emulator**, such as a leaner executor or FastDDS profiles. This might give up to 2x, which is not enough on its own, but it is worth revisiting once the wasm processes exist.

## Running it

```bash
scripts/web/build-image.sh        # arm64 image -> web/build/images/rosweb.erofs
scripts/web/build-site.sh         # site -> web/dist
node scripts/web/serve.mjs web/dist 8080
```

Then open `http://localhost:8080/`. The page needs Node 24.20+ to build, and Chrome, Edge or Firefox with SharedArrayBuffer and JSPI to run.

The headless benchmarks:

```bash
node scripts/web/vm-run.mjs --cpus 4 --mount scripts/web/bench:/bench "bash /bench/gz-step.sh 0.01"
```
