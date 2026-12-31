"use client";

import { useState } from "react";
import type { TestAttempt } from "@/lib/dwo/testAttempts";

const colors = {
  PASS: "var(--dwo-color-state-green)",
  FAIL: "var(--dwo-color-state-red)",
  BLOCKED: "var(--dwo-color-state-amber)",
  UNKNOWN: "var(--dwo-color-text-muted)",
  NOT_RUN: "var(--dwo-color-text-muted)",
};

export default function TestAttempts({ rows }: { rows: TestAttempt[] }) {
  const [filter, setFilter] = useState("");
  const [result, setResult] = useState("ALL");
  const visible = rows.filter(row => (result === "ALL" || row.integrated === result) &&
    [row.campaign_id, row.case_id, row.attempt_id].some(value =>
      value.toLowerCase().includes(filter.trim().toLowerCase())));
  return <section aria-label="Test results" data-testid="test-attempts"
    style={{padding:"16px", marginTop:"12px", border:"1px solid var(--dwo-color-border-default)", borderRadius:"8px"}}>
    <h2 style={{fontWeight:600}}>Test results · Independent runner</h2>
    {!rows.length ? <p role="status">UNKNOWN · No verified result for this run and build pair.</p> :
      <div style={{ overflowX:"auto" }}>
        <p><code>GWC {rows[0].gwc_sha.slice(0,12)} · DWO {rows[0].dwo_sha.slice(0,12)}</code></p>
        <div style={{display:"flex", flexWrap:"wrap", alignItems:"center", gap:"12px", marginBlock:"12px"}}>
          <label>Filter attempts <input type="search" value={filter} placeholder="Campaign, case or attempt"
            onChange={event => setFilter(event.target.value)} /></label>
          <label>Result <select aria-label="Result filter" value={result} onChange={event => setResult(event.target.value)}>
            <option value="ALL">All</option>
            {Object.keys(colors).map(value => <option key={value}>{value}</option>)}
          </select></label>
          <span role="status">{visible.length} of {rows.length} attempts</span>
        </div>
        <table style={{width:"100%",textAlign:"left",fontSize:"14px"}}>
          <thead><tr>{["Campaign","Case","Attempt","GWC","Feed","UI","Result","Evidence"].map(h=>
            <th style={{padding:"8px"}} key={h} scope="col">{h}</th>)}</tr></thead>
          <tbody>{visible.map(r=><tr key={JSON.stringify([r.campaign_id,r.case_id,r.attempt_id])}>
            <td>{r.campaign_id}</td><td>{r.case_id}</td>
            <td>{r.attempt_id}{r.previous_attempt_id && <small> · after {r.previous_attempt_id}</small>}</td>
            {([r.gwc,r.feed,r.ui,r.integrated] as const).map((v,i)=>
              <td style={{padding:"8px",fontWeight:600,color:colors[v]}} key={i}>{v}</td>)}
            <td>{r.evidence_refs.length ? <details><summary>{r.evidence_refs.length} refs</summary>
              {r.evidence_refs.map((ref,i)=><div key={i}><code>{ref}</code></div>)}</details> : "—"}
              {r.previousAttempt && <details>
                <summary>Previous attempt {r.previousAttempt.attempt_id} · {r.previousAttempt.integrated}</summary>
                <div><code>GWC {r.previousAttempt.gwc_sha} · DWO {r.previousAttempt.dwo_sha}</code></div>
                {r.previousAttempt.evidence_refs.map((ref, i) => <div key={i}><code>{ref}</code></div>)}
              </details>}
            </td>
          </tr>)}</tbody>
        </table>
      </div>}
  </section>;
}
