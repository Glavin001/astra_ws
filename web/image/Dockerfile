# rosweb guest image: the ROS 2 workspace as an aarch64 Linux root file system
# for unkernel (Linux on WebAssembly). Built for linux/arm64; on an x86 host
# this needs QEMU binfmt (scripts/web/build-image.sh sets it up).
#
# Everything here is the stock ROS 2 Humble arm64 distribution plus this
# workspace, built with colcon exactly as on a PC.
# Built for linux/arm64 (the guest is aarch64): scripts/web/build-image.sh passes --platform.
FROM ros:humble-ros-base

ENV DEBIAN_FRONTEND=noninteractive

# Simulator and navigation stack (same as docker/sim/Dockerfile, minus the
# desktop GUI tools), the standard web bridge, and Mesa for guest GL.
RUN apt-get update && apt-get install -y --no-install-recommends \
        sudo iproute2 less nano procps \
        python3-pip python3-colcon-common-extensions \
        ros-humble-robot-state-publisher \
        ros-humble-joint-state-publisher \
        ros-humble-xacro \
        ros-humble-navigation2 \
        ros-humble-nav2-bringup \
        ros-humble-ros-gz \
        ros-humble-foxglove-bridge \
        ros-humble-tf2-tools \
        ros-humble-rmw-cyclonedds-cpp \
        libgl1-mesa-dri libegl-mesa0 libgles2 mesa-utils \
    && rm -rf /var/lib/apt/lists/*

# Python dependencies of astra_controller's IK path (urchin without its
# optional viewer, mr_urdf_loader, ModernRobotics, pytransform3d) and MuJoCo.
COPY non_ros_src/ModernRobotics /tmp/pydeps/ModernRobotics
COPY non_ros_src/mr_urdf_loader /tmp/pydeps/mr_urdf_loader
COPY non_ros_src/urchin /tmp/pydeps/urchin
# An optional extra CA (a TLS-intercepting proxy on the build host) comes in as
# a build secret, so it never lands in the image: --secret id=ca,src=FILE.
RUN --mount=type=secret,id=ca,required=false \
    if [ -s /run/secrets/ca ]; then export PIP_CERT=/run/secrets/ca; fi \
    && pip3 install --no-cache-dir \
        "numpy<2" scipy lxml networkx trimesh six pillow pycollada pytransform3d mujoco \
    && pip3 install --no-cache-dir --no-deps \
        /tmp/pydeps/ModernRobotics/packages/Python /tmp/pydeps/urchin /tmp/pydeps/mr_urdf_loader \
    && rm -rf /tmp/pydeps

# The workspace, built with colcon (hardware-only packages are skipped).
# On an x86 host this step runs under qemu-user, where jammy's CMake 3.22
# loses find_library() results in ament's package config files
# (builtin_interfaces "couldn't be found"); a newer CMake from PyPI, used for
# this step only and removed after, does not. The image keeps Ubuntu's CMake.
COPY src /opt/ws/src
RUN --mount=type=secret,id=ca,required=false \
    if [ -s /run/secrets/ca ]; then export PIP_CERT=/run/secrets/ca; fi \
    && pip3 install --no-cache-dir --target /tmp/cmake "cmake==3.28.*" \
    && export PATH="/tmp/cmake/cmake/data/bin:$PATH" \
    && . /opt/ros/humble/setup.sh && cd /opt/ws \
    && colcon build --merge-install \
        --packages-skip usb_cam astra_moveit_config \
        --cmake-args -DCMAKE_BUILD_TYPE=Release -DBUILD_TESTING=OFF \
    && rm -rf build log /tmp/cmake \
    && (python3 -m compileall -q -j0 /opt/ros/humble /opt/ws/install /usr/local/lib/python3.10 >/dev/null 2>&1 || true)

# Image-level adaptations (no project files change): Gazebo server-only when
# ROSWEB_GZ_HEADLESS=1 (set for login shells in profile.d/ros.sh).
COPY web/image/patches /usr/lib/rosweb/patches
RUN /usr/lib/rosweb/patches/gz-headless.sh

# unkernel integration: PID 1, poweroff/halt/reboot, the image's user.
COPY web/image/rootfs/ /
RUN chmod 0440 /etc/sudoers.d/kw-user \
    && useradd -m -u 1000 -s /bin/bash user \
    && echo rosweb > /usr/lib/kw-distro \
    && ln -sf /usr/local/sbin/kw-init /sbin/init
