"""Deploy or update the Workbench 6 SecOps agent on Vertex AI Agent Runtime with Agent Identity."""
from __future__ import annotations
import argparse, os, vertexai
from vertexai import types

PROJECT = os.environ.get("GCP_PROJECT_ID", "zerotrust-dev-c2pig")
LOCATION = os.environ.get("GCP_REGION", "us-central1")
DISPLAY_NAME = "0trust-wb6-secops-agent"


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--update", help="existing reasoningEngines resource name to update in place")
    args = p.parse_args()
    client = vertexai.Client(project=PROJECT, location=LOCATION, http_options={"api_version": "v1beta1"})
    cfg = {
        "display_name": DISPLAY_NAME,
        "description": "Workbench 6 AI SecOps Analyst Agent. Holds no secrets; authenticates with its Agent Identity.",
        "identity_type": types.IdentityType.AGENT_IDENTITY,
        "min_instances": 0,
        "max_instances": 1,
        "source_packages": ["secops_agent.py", "requirements.txt"],
        "entrypoint_module": "secops_agent",
        "entrypoint_object": "agent",
        "requirements_file": "requirements.txt",
        "python_version": "3.12",
        "class_methods": [
            {
                "name": "mint_credential",
                "api_mode": "",
                "parameters": {
                    "type": "object",
                    "properties": {"audience": {"type": "string"}},
                    "required": ["audience"],
                },
            },
            {
                "name": "triage",
                "api_mode": "",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "base_url": {"type": "string"},
                        "audience": {"type": "string"},
                        "session_id": {"type": "string"},
                        "user": {"type": "string"},
                        "prompt": {"type": "string"},
                        "traceparent": {"type": "string"},
                    },
                    "required": ["base_url", "audience", "session_id", "user"],
                },
            },
        ],
    }
    os.chdir(os.path.dirname(os.path.abspath(__file__)))
    if args.update:
        remote = client.agent_engines.update(name=args.update, config=cfg)
    else:
        remote = client.agent_engines.create(config=cfg)
    print(f"agent_engine_resource = {remote.api_resource.name}")
    print(f"effective_identity = {getattr(remote.api_resource.spec, 'effective_identity', None)}")


if __name__ == "__main__":
    main()
