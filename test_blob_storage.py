import asyncio
import os

from dotenv import load_dotenv
from azure.identity.aio import DefaultAzureCredential
from azure.storage.blob.aio import BlobServiceClient

load_dotenv(dotenv_path=".env")


async def main():
    account_url = os.environ["AZURE_STORAGE_ACCOUNT_URL"]
    container_name = os.environ["AZURE_STORAGE_CONTAINER_NAME"]

    print(f"Account URL: {account_url}")
    print(f"Container: {container_name}")

    async with DefaultAzureCredential() as credential:
        service = BlobServiceClient(account_url=account_url, credential=credential)
        container = service.get_container_client(container_name)
        names = [blob.name async for blob in container.list_blobs()]

    print(f"Success. Found {len(names)} blob(s):")
    for name in names:
        print(f" - {name}")


asyncio.run(main())