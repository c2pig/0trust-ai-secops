"""Deploy or update the Workbench 6 SecOps agent on Vertex AI Agent Runtime with Agent Identity."""
from __future__ import annotations
import argparse, os, vertexai
from google.genai import types
from vertexai import agent_engines
from secops_agent import SecOpsAgent

PROJECT = os.environ.get("GCP_PROJECT_ID", "zerotrust-dev-c2pig")
LOCATION = os.environ.get("GCP_REGION", "us-central1")
DISPLAY_NAME = "0trust-wb6-secops-agent"


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--update", help="existing reasoningEngines resource name to update in place")
    args = p.parse_args()
    client = vertexai.Client(project=PROJECT, location=LOCATION)
    cfg = {
        "display_name": DISPLAY_NAME,
        "identity_type": types.IdentityType.AGENT_IDENTITY,
        "requirements": ["requests>=2.31.0", "google-auth>=2.29.0"],
        "extra_packages": ["secops_agent.py"],
        "min_instances": 0,
        "max_instances": 1,
    }
    if args.update:
        remote = client.agent_engines.update(name=args.update, agent=SecOpsAgent(), config=cfg)
    else:
        remote = client.agent_engines.create(agent=SecOpsAgent(), config=cfg)
    print(f"agent_engine_resource = {remote.api_resource.name}")


if __name__ == "__main__":
    main()
