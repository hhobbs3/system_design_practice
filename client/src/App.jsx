import { BrowserRouter, Link, Route, Routes } from 'react-router-dom'
import UserList from './pages/UserList.jsx'
import UserProfile from './pages/UserProfile.jsx'

export default function App() {
  return (
    <BrowserRouter>
      <div className="sheet">
        <header className="mast">
          <div>
            <p className="kicker">Single server</p>
            <h1>
              <Link to="/">Directory</Link>
            </h1>
          </div>
          <p className="kicker">One container</p>
        </header>
        <p className="lede">
          The page, the JSON API, and the SQLite file are all in this container.
        </p>
        <Routes>
          <Route path="/" element={<UserList />} />
          <Route path="/users/:id" element={<UserProfile />} />
          <Route path="*" element={<p className="status">This page is not on the server.</p>} />
        </Routes>
      </div>
    </BrowserRouter>
  )
}
