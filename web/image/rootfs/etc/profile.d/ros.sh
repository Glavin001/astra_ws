# ROS 2 environment for login shells in the rosweb image.
export LANG=${LANG:-C.UTF-8}
if [ -f /opt/ros/humble/setup.sh ]; then
  . /opt/ros/humble/setup.sh
  [ -f /opt/ws/install/setup.sh ] && . /opt/ws/install/setup.sh
fi
export ROS_LOCALHOST_ONLY=1
