#!/usr/bin/env python3
"""Real-time factor of a running ROS 2 simulation, from /clock against wall time.

    rtf.py [--seconds 30] [--window 5]

Prints one line per window (sim seconds per wall second) and a summary line
"RTF mean=... min=..." at the end. Simulator-independent: any sim that
publishes /clock (Gazebo via ros_gz_bridge, MuJoCo, Isaac, ...).
"""
import argparse
import time

import rclpy
from rclpy.node import Node
from rclpy.qos import qos_profile_sensor_data
from rosgraph_msgs.msg import Clock


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--seconds", type=float, default=30.0)
    ap.add_argument("--window", type=float, default=5.0)
    ap.add_argument("--wait", type=float, default=600.0, help="max wall seconds to wait for the first /clock")
    a = ap.parse_args()
    rclpy.init()
    node = Node("rosweb_rtf")
    last = {"sim": None, "n": 0}

    def on_clock(msg):
        last["sim"] = msg.clock.sec + msg.clock.nanosec * 1e-9
        last["n"] += 1

    node.create_subscription(Clock, "/clock", on_clock, qos_profile_sensor_data)
    t_wait = time.monotonic()
    while last["sim"] is None and time.monotonic() - t_wait < a.wait:
        rclpy.spin_once(node, timeout_sec=0.5)
    if last["sim"] is None:
        print("RTF no /clock", flush=True)
        return 1
    print(f"first /clock after {time.monotonic() - t_wait:.1f} s wall", flush=True)
    rtfs = []
    w0, s0, n0 = time.monotonic(), last["sim"], last["n"]
    end = w0 + a.seconds
    while time.monotonic() < end:
        rclpy.spin_once(node, timeout_sec=0.1)
        now = time.monotonic()
        if now - w0 >= a.window:
            r = (last["sim"] - s0) / (now - w0)
            hz = (last["n"] - n0) / (now - w0)
            rtfs.append(r)
            print(f"rtf={r:.3f} clock_hz={hz:.0f} sim_t={last['sim']:.1f}", flush=True)
            w0, s0, n0 = now, last["sim"], last["n"]
    if rtfs:
        print(f"RTF mean={sum(rtfs)/len(rtfs):.3f} min={min(rtfs):.3f} max={max(rtfs):.3f}", flush=True)
    node.destroy_node()
    rclpy.shutdown()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
