#!/bin/bash
# CPU that idle ROS 2 nodes spend on /clock: 10 static_transform_publisher
# nodes with use_sim_time, the clock coming from Gazebo at a STEP-second step.
#   bash clock-cost.sh rmw_fastrtps_cpp true 0.01
export RMW_IMPLEMENTATION=${1:-rmw_fastrtps_cpp}; SIM=${2:-true}; STEP=${3:-0.01}
share=$(ros2 pkg prefix aharobot_sim_bringup)/share/aharobot_sim_bringup
export IGN_GAZEBO_RESOURCE_PATH=$share/models
ign gazebo -s -r $share/worlds/nav_test.sdf > /tmp/gz.log 2>&1 &
ros2 run ros_gz_bridge parameter_bridge /clock@rosgraph_msgs/msg/Clock[gz.msgs.Clock > /dev/null 2>&1 &
until ign topic -l 2>/dev/null | grep -q /world/nav_test/clock; do sleep 2; done
ign service -s /world/nav_test/set_physics --reqtype ignition.msgs.Physics \
  --reptype ignition.msgs.Boolean --timeout 30000 --req "max_step_size: $STEP, real_time_factor: 1.0" >/dev/null
for i in $(seq 10); do
  /opt/ros/humble/lib/tf2_ros/static_transform_publisher --x 0 --frame-id a$i --child-frame-id b$i \
    --ros-args -p use_sim_time:=$SIM >/dev/null 2>&1 &
done
sleep 45
pids=$(pgrep -f "static_transform_publisher --x 0 --frame-id a" | tr '\n' ' ')
ticks() { for p in $pids; do awk '{print $14+$15}' /proc/$p/stat; done | awk '{s+=$1} END{print s}'; }
a=$(ticks); sleep 20; b=$(ticks)
hz=$(getconf CLK_TCK)
echo "RMW=$RMW_IMPLEMENTATION use_sim_time=$SIM step=$STEP: $(( (b-a) * 100 / hz / 20 / 10 ))% CPU per node"
python3 "$(dirname "$0")/rtf.py" --seconds 10 --window 10 | tail -1
kill $(jobs -p) 2>/dev/null; pkill -f "static_transform_publisher|ign gazebo|gz sim|parameter_bridge"; sleep 2
