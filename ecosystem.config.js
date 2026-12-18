module.exports = {
  apps: [
    {
      name: 'fake-ssh',
      script: 'index.js',
      exec_mode: 'fork',
      cwd: './',
      instances: 1,
      autorestart: true,
      max_restarts: 10,
      min_uptime: '10s',
      restart_delay: 5000,
      max_memory_restart: '50M',
      env: {
        NODE_ENV: 'production',
      },
      out_file: 'logs/out.log',
      error_file: 'logs/err.log',
      merge_logs: true,
      kill_timeout: 5000,
      watch: false,
    },
  ],
};
