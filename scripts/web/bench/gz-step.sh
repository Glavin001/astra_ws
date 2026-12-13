#!/bin/bash
# Gazebo-only real-time factor of the astra_ws world inside the guest, after
# changing the physics step at runtime through Gazebo's standard
# /world/<name>/set_physics service (no file in the workspace is edited).
#   node scripts/web/vm-run.mjs --mount scripts/web/bench:/bench "bash /bench/gz-step.sh 0.01"
STEP=${1:-0.001}
share=$(ros2 pkg prefix aharobot_sim_bringup)/share/aharobot_sim_bringup
export IGN_GAZEBO_RESOURCE_PATH=$share/models
ign gazebo -s -r $share/worlds/nav_test.sdf > /tmp/gz.log 2>&1 &
ros2 run ros_gz_bridge parameter_bridge /clock@rosgraph_msgs/msg/Clock[gz.msgs.Clock > /dev/null 2>&1 &
until ign topic -l 2>/dev/null | grep -q /world/nav_test/clock; do sleep 2; done
ign service -s /world/nav_test/set_physics --reqtype ignition.msgs.Physics \
  --reptype ignition.msgs.Boolean --timeout 30000 --req "max_step_size: $STEP, real_time_factor: 1.0"
python3 "$(dirname "$0")/rtf.py" --wait 600 --seconds 60 --window 15
top -b -n1 -w 150 | sed -n '7,14p'
kill $(jobs -p) 2>/dev/null; pkill -f "ign gazebo|gz sim"
