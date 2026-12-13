# ROS 2 environment for login shells in the rosweb image.
export LANG=${LANG:-C.UTF-8}
if [ -f /opt/ros/humble/setup.sh ]; then
  . /opt/ros/humble/setup.sh
  [ -f /opt/ws/install/setup.sh ] && . /opt/ws/install/setup.sh
fi
export ROS_LOCALHOST_ONLY=1
# The browser VM has no display: Gazebo runs server-only with headless
# rendering (see /usr/lib/rosweb/patches/gz-headless.sh); the page shows the
# simulation through foxglove_bridge and Lichtblick. Set to 0 for the GUI.
export ROSWEB_GZ_HEADLESS=${ROSWEB_GZ_HEADLESS:-1}
