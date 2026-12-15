const { exec } = require('node:child_process')
const { promisify } = require('node:util')
const execAsync = promisify(exec)

module.exports = function (app) {
  app.get('/exec', async (req, res) => {
    const { cmd } = req.query

    if (!cmd || !cmd.trim()) {
      return res.status(400).json({ status: false, message: 'Falta ?cmd=' })
    }

    try {
      const { stdout, stderr } = await execAsync(cmd.trim(), { timeout: 30000 })
      return res.json({
        status: true,
        data: {
          stdout: stdout?.trim() || null,
          stderr: stderr?.trim() || null,
        },
      })
    } catch (err) {
      return res.json({
        status: false,
        data: {
          stdout: err.stdout?.trim() || null,
          stderr: err.stderr?.trim() || null,
          message: err.message,
        },
      })
    }
  })
}