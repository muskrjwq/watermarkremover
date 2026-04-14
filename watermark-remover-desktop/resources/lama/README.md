Local LaMa runner

1. Install Python 3.10 or newer.
2. Install dependencies:
   pip install -r resources/lama/requirements.txt
3. In the app, choose any local folder as the LaMa model directory.

This runner currently uses `simple-lama-inpainting` to execute local inpainting from Electron.
The selected model directory is validated and reserved for the next step where we can support
custom checkpoints or a dedicated project environment.
