import asyncio
import logging
import os
from dotenv import load_dotenv

load_dotenv(".env", override=True)
logging.basicConfig(level=logging.WARNING)

from agents.workflow import InputExecutor

async def main():
    loader = InputExecutor(
        storage_account_url=os.environ["AZURE_STORAGE_ACCOUNT_URL"],
        container_name=os.environ["AZURE_STORAGE_CONTAINER_NAME"],
    )
    content = await loader._load_reference_files(
        os.environ["AZURE_STORAGE_CONTAINER_NAME"]
    )
    print(f"Loaded {len(content)} text character(s).")

asyncio.run(main())