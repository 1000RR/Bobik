# The config and certificates are mounted, see ../docker-compose.yaml
FROM nginx:1.30.9-alpine
CMD ["nginx", "-c", "/etc/nginx/bobik/nginx.conf", "-g", "daemon off;"]
# without this, deploy.sh would take an nginx that keeps restarting for a running one.
# Connecting to the port instead would add a line to the log each time
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --start-interval=1s CMD netstat -ltn | grep -q ':443 '
