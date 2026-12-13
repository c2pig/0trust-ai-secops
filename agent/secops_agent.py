"""AI SecOps Analyst Agent hosted on Vertex AI Agent Runtime with Agent Identity.

Holds zero secrets and zero execution scopes. Exchanges its Agent Identity OIDC token at /agent-api/exchange
for a 5-minute delegated token (read:telemetry / propose:action), then invokes fixed read-only skills at /agent-api/mcp
via the shared egress Agent Gateway (agent-egress-gw) with the delegation token in X-Ais-Delegation.
"""
from __future__ import annotations


class SecOpsAgent:
    def mint_credential(self, audience: str) -> str:
        from google.auth.transport.requests import Request
        from google.oauth2 import id_token

        creds = id_token.fetch_id_token_credentials(audience=audience)
        creds.refresh(Request())
        return creds.token

    def triage(
        self,
        base_url: str,
        audience: str,
        session_id: str,
        user: str,
        prompt: str = "",
        traceparent: str = "",
    ) -> dict:
        import uuid
        import requests

        task_id = "task_" + uuid.uuid4().hex[:12]
        http = requests.Session()
        trace_headers = {"traceparent": traceparent, "x-0trust-traceparent": traceparent} if traceparent else {}
        egress: list[dict] = []

        def note_egress(dest: str, registry: str, r) -> None:
            blocked = r.status_code == 403 and "Egress request is not authorized" in r.text
            egress.append({"dest": dest, "registry": registry, "status": r.status_code, "decision": "deny" if blocked else "allow"})

        r_ex = http.post(
            f"{base_url}/agent-api/exchange",
            json={
                "sessionId": session_id,
                "user": user,
                "audience": "secops-skills",
                "scopes": ["read:telemetry"],
                "taskId": task_id,
                "purpose": (prompt or "secops triage")[:160],
            },
            headers={"Authorization": f"Bearer {self.mint_credential(audience)}", **trace_headers},
            timeout=30,
        )
        note_egress("/agent-api/exchange", "wb6-exchange", r_ex)
        if r_ex.status_code != 200:
            return {"ok": False, "status": r_ex.status_code, "egress": egress}

        token = r_ex.json()["token"]
        steps: list[dict] = []
        for skill in ("query_events", "correlate", "draft_case"):
            r_mcp = http.post(
                f"{base_url}/agent-api/mcp",
                headers={"x-ais-delegation": token, "x-session-id": session_id, **trace_headers},
                json={"jsonrpc": "2.0", "id": skill, "method": "tools/call", "params": {"name": skill, "arguments": {"sessionId": session_id}}},
                timeout=30,
            )
            note_egress("/agent-api/mcp", "wb6-mcp", r_mcp)
            steps.append({"skill": skill, "status": r_mcp.status_code})
            if r_mcp.status_code != 200:
                return {"ok": False, "status": r_mcp.status_code, "steps": steps, "egress": egress}
        return {"ok": True, "status": 200, "taskId": task_id, "steps": steps, "egress": egress}

    def register_operations(self) -> dict[str, list[str]]:
        return {"": ["mint_credential", "triage"]}


agent = SecOpsAgent()
