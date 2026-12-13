#!/usr/bin/env python3
"""Send one Nav2 NavigateToPose goal and report how it went, in wall and sim time.

    nav_goal.py [--x 2.0] [--y 0.0] [--frame map] [--timeout 600]

Waits for the navigate_to_pose action server (Nav2 up and active), sends the
goal, and prints "NAV result=<status> wall=<s> sim=<s> dist=<m>" where dist is
the final distance to the goal from /odom (odom == map in ground-truth mode).
"""
import argparse
import math
import time

import rclpy
import rclpy.parameter
from action_msgs.msg import GoalStatus
from nav2_msgs.action import NavigateToPose
from nav_msgs.msg import Odometry
from rclpy.action import ActionClient
from rclpy.node import Node
from rclpy.qos import qos_profile_sensor_data


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--x", type=float, default=2.0)
    ap.add_argument("--y", type=float, default=0.0)
    ap.add_argument("--frame", default="map")
    ap.add_argument("--timeout", type=float, default=600.0)
    a = ap.parse_args()
    rclpy.init()
    node = Node("rosweb_nav_goal", parameter_overrides=[rclpy.parameter.Parameter("use_sim_time", value=True)])
    pose = {}
    node.create_subscription(Odometry, "/odom", lambda m: pose.update(x=m.pose.pose.position.x, y=m.pose.pose.position.y), qos_profile_sensor_data)
    client = ActionClient(node, NavigateToPose, "navigate_to_pose")
    t0 = time.monotonic()
    while not client.wait_for_server(timeout_sec=1.0):
        if time.monotonic() - t0 > a.timeout:
            print("NAV result=no_server", flush=True)
            return 1
    print(f"navigate_to_pose server up after {time.monotonic() - t0:.1f} s wall", flush=True)
    # Nav2's lifecycle may still be activating; the action rejects goals until then.
    goal = NavigateToPose.Goal()
    goal.pose.header.frame_id = a.frame
    goal.pose.pose.position.x = a.x
    goal.pose.pose.position.y = a.y
    goal.pose.pose.orientation.w = 1.0
    while True:
        goal.pose.header.stamp = node.get_clock().now().to_msg()
        fut = client.send_goal_async(goal)
        rclpy.spin_until_future_complete(node, fut, timeout_sec=60.0)
        handle = fut.result()
        if handle is not None and handle.accepted:
            break
        if time.monotonic() - t0 > a.timeout:
            print("NAV result=rejected", flush=True)
            return 1
        print("goal rejected (Nav2 still activating?); retrying", flush=True)
        time.sleep(3.0)
    w0, s0 = time.monotonic(), node.get_clock().now().nanoseconds * 1e-9
    print("goal accepted", flush=True)
    res = handle.get_result_async()
    while not res.done():
        rclpy.spin_once(node, timeout_sec=1.0)
        if time.monotonic() - w0 > a.timeout:
            print("NAV result=timeout", flush=True)
            return 1
    w, s = time.monotonic() - w0, node.get_clock().now().nanoseconds * 1e-9 - s0
    status = {GoalStatus.STATUS_SUCCEEDED: "succeeded", GoalStatus.STATUS_ABORTED: "aborted", GoalStatus.STATUS_CANCELED: "canceled"}.get(res.result().status, str(res.result().status))
    d = math.hypot(pose.get("x", float("nan")) - a.x, pose.get("y", float("nan")) - a.y)
    print(f"NAV result={status} wall={w:.1f} sim={s:.1f} dist={d:.3f}", flush=True)
    node.destroy_node()
    rclpy.shutdown()
    return 0 if status == "succeeded" else 1


if __name__ == "__main__":
    raise SystemExit(main())
