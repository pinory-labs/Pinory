import React, { lazy, Suspense, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { load, save, type Item } from "./bridge";
import "./style.css";

const Summary = lazy(() => import("./Summary"));

function App() {
  const [items, setItems] = useState<Item[]>([]);
  const [title, setTitle] = useState("");
  const [route, setRoute] = useState(location.hash);
  const [status, setStatus] = useState("加载中…");
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const writing = useRef(false);

  useEffect(() => {
    let live = true;
    load().then(items => {
      if (live) { setItems(items); setStatus("已就绪"); setReady(true); }
    }).catch(error => { if (live) setStatus(error.message); });
    const change = () => setRoute(location.hash);
    addEventListener("hashchange", change);
    return () => { live = false; removeEventListener("hashchange", change); };
  }, []);

  async function commit(next: Item[]): Promise<boolean> {
    if (writing.current || !ready) return false;
    writing.current = true;
    setBusy(true);
    try { await save(next); setItems(next); setStatus("已保存"); return true; }
    catch (error) { setStatus((error as Error).message); return false; }
    finally { writing.current = false; setBusy(false); }
  }

  return <main>
    <header><h1>轻清单</h1><nav><a href="#list">清单</a><a href="#summary">统计</a></nav></header>
    {route === "#summary" ? <Suspense fallback={<p>正在加载统计…</p>}><Summary items={items}/></Suspense> : <>
      <form onSubmit={async event => {
        event.preventDefault();
        if (title.trim() && await commit([...items, { id: crypto.randomUUID(), title: title.trim(), done: false }])) setTitle("");
      }}>
        <label>事项<input value={title} onChange={event => setTitle(event.target.value)} maxLength={200}/></label>
        <button disabled={!ready || busy || !title.trim()}>添加</button>
      </form>
      <ul>{items.map(item => <li key={item.id}>
        <label><input type="checkbox" checked={item.done} disabled={busy}
          onChange={() => void commit(items.map(value => value.id === item.id ? { ...value, done: !value.done } : value))}/>{item.title}</label>
        <button disabled={busy} onClick={() => void commit(items.filter(value => value.id !== item.id))}
          aria-label={"删除 " + item.title}>删除</button>
      </li>)}</ul>
    </>}
    <output aria-live="polite">{status}</output>
  </main>;
}

createRoot(document.getElementById("root")!).render(<App/>);
