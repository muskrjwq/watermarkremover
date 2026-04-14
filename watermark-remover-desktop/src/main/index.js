import { app, shell, BrowserWindow, ipcMain, dialog } from 'electron'
import { randomUUID } from 'crypto'
import { spawn } from 'child_process'
import { join } from 'path'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset'

const LAMA_CONFIG_FILE = 'lama-config.json'

const getLamaConfigPath = () => join(app.getPath('userData'), LAMA_CONFIG_FILE)

const readLamaConfig = async () => {
  try {
    const content = await readFile(getLamaConfigPath(), 'utf8')
    return JSON.parse(content)
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      return {
        modelDir: ''
      }
    }

    throw error
  }
}

const writeLamaConfig = async (config) => {
  const filePath = getLamaConfigPath()
  await mkdir(join(filePath, '..'), { recursive: true })
  await writeFile(filePath, JSON.stringify(config, null, 2), 'utf8')
}

const decodeDataUrl = (dataUrl) => {
  const match = /^data:(.+?);base64,(.+)$/.exec(dataUrl || '')
  if (!match) {
    throw new Error('Invalid image payload.')
  }

  return Buffer.from(match[2], 'base64')
}

const getLamaRunnerPath = () => join(app.getAppPath(), 'resources', 'lama', 'runner.py')

const ensureAccessibleDir = async (dirPath, label) => {
  if (!dirPath) {
    throw new Error(`${label} is not configured.`)
  }

  let dirStat
  try {
    dirStat = await stat(dirPath)
  } catch {
    throw new Error(`${label} does not exist: ${dirPath}`)
  }

  if (!dirStat.isDirectory()) {
    throw new Error(`${label} is not a folder: ${dirPath}`)
  }
}

const runPythonProcess = (args, cwd) =>
  new Promise((resolve, reject) => {
    const child = spawn('python', args, {
      cwd,
      windowsHide: true
    })

    let stdout = ''
    let stderr = ''

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString()
    })

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString()
    })

    child.on('error', (error) => {
      reject(
        new Error(
          `Unable to start Python. Install Python 3.10+ and ensure the \`python\` command works. ${error.message}`
        )
      )
    })

    child.on('close', (code) => {
      if (code === 0) {
        resolve({ stdout, stderr })
        return
      }

      reject(
        new Error(
          stderr.trim() ||
            stdout.trim() ||
            `LaMa runner exited with code ${code}.`
        )
      )
    })
  })

const runLocalLamaInpaint = async ({ imageDataUrl, maskDataUrl }) => {
  const config = await readLamaConfig()
  await ensureAccessibleDir(config.modelDir, 'LaMa model directory')

  const runnerPath = getLamaRunnerPath()
  const sessionDir = await mkdtemp(join(tmpdir(), 'watermark-remover-lama-'))

  const imagePath = join(sessionDir, `${randomUUID()}-image.png`)
  const maskPath = join(sessionDir, `${randomUUID()}-mask.png`)
  const outputPath = join(sessionDir, `${randomUUID()}-output.png`)

  try {
    await writeFile(imagePath, decodeDataUrl(imageDataUrl))
    await writeFile(maskPath, decodeDataUrl(maskDataUrl))

    await runPythonProcess(
      [
        runnerPath,
        '--model-dir',
        config.modelDir,
        '--image',
        imagePath,
        '--mask',
        maskPath,
        '--output',
        outputPath
      ],
      sessionDir
    )

    const outputBuffer = await readFile(outputPath)
    return {
      dataUrl: `data:image/png;base64,${outputBuffer.toString('base64')}`
    }
  } finally {
    await rm(sessionDir, { recursive: true, force: true })
  }
}

function createWindow() {
  // Create the browser window.
  const mainWindow = new BrowserWindow({
    width: 900,
    height: 670,
    show: false,
    autoHideMenuBar: true,
    ...(process.platform === 'linux' ? { icon } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false
    }
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow.show()
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url)
    return { action: 'deny' }
  })

  // HMR for renderer base on electron-vite cli.
  // Load the remote URL for development or the local html file for production.
  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

// This method will be called when Electron has finished
// initialization and is ready to create browser windows.
// Some APIs can only be used after this event occurs.
app.whenReady().then(() => {
  // Set app user model id for windows
  electronApp.setAppUserModelId('com.electron')

  // Default open or close DevTools by F12 in development
  // and ignore CommandOrControl + R in production.
  // see https://github.com/alex8088/electron-toolkit/tree/master/packages/utils
  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  ipcMain.handle('lama:get-status', async () => {
    const config = await readLamaConfig()
    return {
      configured: Boolean(config.modelDir),
      modelDir: config.modelDir || ''
    }
  })

  ipcMain.handle('lama:select-model-dir', async () => {
    const result = await dialog.showOpenDialog({
      title: 'Select LaMa model directory',
      properties: ['openDirectory']
    })

    if (result.canceled || !result.filePaths.length) {
      return {
        canceled: true
      }
    }

    const nextConfig = {
      ...(await readLamaConfig()),
      modelDir: result.filePaths[0]
    }

    await writeLamaConfig(nextConfig)

    return {
      canceled: false,
      configured: true,
      modelDir: nextConfig.modelDir
    }
  })

  ipcMain.handle('lama:run-inpaint', async (_event, payload) => {
    return await runLocalLamaInpaint(payload)
  })

  // IPC test
  ipcMain.on('ping', () => console.log('pong'))

  createWindow()

  app.on('activate', function () {
    // On macOS it's common to re-create a window in the app when the
    // dock icon is clicked and there are no other windows open.
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

// Quit when all windows are closed, except on macOS. There, it's common
// for applications and their menu bar to stay active until the user quits
// explicitly with Cmd + Q.
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

// In this file you can include the rest of your app's specific main process
// code. You can also put them in separate files and require them here.
