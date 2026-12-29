#!/bin/sh
# Some servers have IPv6 switched off; Nginx would refuse to start if asked to listen on it.
[ -s /proc/net/if_inet6 ] || sed -i '/listen \[::\]/d' /etc/nginx/conf.d/default.conf
