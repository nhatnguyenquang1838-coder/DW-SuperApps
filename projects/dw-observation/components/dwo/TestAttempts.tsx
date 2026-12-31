import type { TestAttempt } from "@/lib/dwo/testAttempts";

const colors = { PASS: "#16a34a", FAIL: "#dc2626", BLOCKED: "#d97706", UNKNOWN: "#64748b", NOT_RUN: "#64748b" };

export default function TestAttempts({ rows }: { rows: TestAttempt[] }) {
  return <section aria-label="Test results" data-testid="test-attempts"
    style={{padding:"16px", marginTop:"12px", border:"1px solid var(--dwo-color-border-default)", borderRadius:"8px"}}>
    <h2 style={{fontWeight:600}}>Test results · Independent runner</h2>
    {!rows.length ? <p role="status">UNKNOWN · No verified result for this run and build pair.</p> :
      <div style={{ overflowX:"auto" }}>
        <p><code>GWC {rows[0].gwc_sha.slice(0,12)} · DWO {rows[0].dwo_sha.slice(0,12)}</code></p>
        <table style={{width:"100%",textAlign:"left",fontSize:"14px"}}>
          <thead><tr>{["Campaign","Case","Attempt","GWC","Feed","UI","Result","Evidence"].map(h=>
            <th style={{padding:"8px"}} key={h} scope="col">{h}</th>)}</tr></thead>
          <tbody>{rows.map(r=><tr key={JSON.stringify([r.campaign_id,r.case_id,r.attempt_id])}>
            <td>{r.campaign_id}</td><td>{r.case_id}</td>
            <td>{r.attempt_id}{r.previous_attempt_id && <small> · after {r.previous_attempt_id}</small>}</td>
            {([r.gwc,r.feed,r.ui,r.integrated] as const).map((v,i)=>
              <td style={{padding:"8px",fontWeight:600,color:colors[v]}} key={i}>{v}</td>)}
            <td>{r.evidence_refs.length ? <details><summary>{r.evidence_refs.length} refs</summary>
              {r.evidence_refs.map((ref,i)=><div key={i}><code>{ref}</code></div>)}</details> : "—"}</td>
          </tr>)}</tbody>
        </table>
      </div>}
  </section>;
}
