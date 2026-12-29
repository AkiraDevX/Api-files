import { spawn } from 'node:child_process'

export default function (app) {
  app.get('/restart', async (req, res) => {
    try {
      res.json({
        status: true,
        message: 'Reiniciando el servidor... espera a que la api se reinicie.'
      });

      setTimeout(() => {
        const child = spawn(process.argv[0], process.argv.slice(1), {
          detached: true,
          stdio: 'inherit',
          cwd: process.cwd()
        });
        child.unref();
        process.exit(0);
      }, 1000);
    } catch (error) {
      return res.status(500).json({
        status: false,
        message: error.message || 'Se ha producido un problema.'
      });
    }
  });
}