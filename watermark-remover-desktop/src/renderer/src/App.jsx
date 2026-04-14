import WatermarkRemover from '../../components/WatermarkRemover'

function App() {
  return (
    <main className="app-shell">
      <div className="app-frame">
        <div className="app-header">
          <h1 className="app-title">Watermark Remover</h1>
          <p className="app-subtitle">Upload an image, draw the region to remove, and preview the result.</p>
        </div>
        <WatermarkRemover />
      </div>
    </main>
  )
}

export default App
