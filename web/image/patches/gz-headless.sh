#!/bin/sh
# Gazebo (ign gazebo / gz sim) started without -s or -g runs a server and a
# GUI, and stops the server when the GUI exits. The browser VM has no display
# for that GUI (the page shows the simulation through a ROS visualizer), so
# this teaches the launcher one environment variable: ROSWEB_GZ_HEADLESS=1
# turns "server and GUI" into "server only, headless rendering" (what
# `-s --headless-rendering` would ask for, including not waiting for a GUI to
# start the world). An explicit -g is left alone.
# Projects' launch files stay unchanged. Idempotent.
set -eu
for rb in /usr/lib/ruby/ignition/cmdgazebo*.rb /usr/lib/ruby/gz/cmdsim*.rb; do
  [ -f "$rb" ] || continue
  grep -q ROSWEB_GZ_HEADLESS "$rb" && continue
  sed -i "s|^\(    options = parse(args)\)\$|\1\n    if ENV['ROSWEB_GZ_HEADLESS'] == '1' \&\& options['gui'] == 0\n      options['server'] = 1\n      options['wait_gui'] = 0\n      options['headless-rendering'] = 1\n    end|" "$rb"
  grep -q "options\['server'\] = 1" "$rb" && echo "gz-headless: patched $rb"
done
