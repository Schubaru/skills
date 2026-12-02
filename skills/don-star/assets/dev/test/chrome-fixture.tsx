// A screen with review chrome floating over it, for extract-chrome.test.ts.
import { createRoot } from 'react-dom/client'
import '../extract'

function Switcher({ count }: { count: number }) {
  return (
    <div data-review-chrome="" className="fixed right-4 bottom-4">
      <button type="button" aria-label="Member state: the author. Change" className="switcher-btn">
        Review switcher
      </button>
      <span>{count}</span>
    </div>
  )
}

function Hero() {
  return (
    <section className="hero" style={{ height: 300 }}>
      <h1>Weight care</h1>
      <p>Real content</p>
    </section>
  )
}

function Footer() {
  return <footer style={{ height: 200 }}>Footer words</footer>
}

function App() {
  return (
    <main>
      <Hero />
      <Footer />
      <Switcher count={2} />
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
