# Requires: azd, python, and the project virtual environment (demovenv).
#
# End-to-end provisioning for the Foundry memory + KB (Foundry IQ) demo.
#
#   1. Provision infrastructure with `azd up` (Bicep -> Search, Storage, Foundry,
#      RBAC) and refresh the local .env from azd outputs.
#   2. Upload raw KB documents to the blob container (source-of-truth).
#   3. Run the data-plane provisioning scripts in order:
#        provision_memory.py            -> Foundry-managed memory store
#        provision_search_index.py      -> Track A: build the index + run the
#                                          indexer (Content Understanding skill
#                                          chunks/embeds), then register it as a
#                                          Foundry project index asset
#        ingest_large_docs.py           -> Track B: push-index the oversized
#                                          textbooks the indexer can't crack
#                                          (DI over SAS URL -> same index)
#        provision_knowledgebase.py     -> create the Foundry IQ knowledge base
#                                          (agentic retrieval) over the index; the
#                                          workflow's KBSearchExecutor queries it
#
# NOTE: azure.yaml's `postprovision` hook only runs provision_memory.py (to
# refresh .env and stand up the memory store during `azd up`). This script runs
# the full data-plane chain, so the index/knowledge base are built here after the
# KB documents are uploaded.
#
# Usage (run from the repo root):
#   ./provision/provision.ps1                       # full run, docs from ./data
#   ./provision/provision.ps1 -KbDocsPath ./mydocs  # docs from a custom folder
#   ./provision/provision.ps1 -SkipAzdUp            # skip infra, just run data-plane steps

[CmdletBinding()]
param(
    [string]$KbDocsPath = "./data",
    [string]$VenvPath = "./demovenv",
    [switch]$SkipAzdUp,
    [switch]$SkipDocUpload
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

# This script lives in the repo's `provision/` folder. Resolve the repo root as
# its parent and operate from there so the relative paths below (./data,
# ./demovenv, ./.env) and the .env consumed by the app/azd stay at the root.
$scriptDir = $PSScriptRoot
$repoRoot = Split-Path $scriptDir -Parent
Push-Location $repoRoot

function Invoke-Step {
    param(
        [Parameter(Mandatory)] [string]$Name,
        [Parameter(Mandatory)] [scriptblock]$Action
    )
    Write-Host "`n=== $Name ===" -ForegroundColor Cyan
    & $Action
    if ($LASTEXITCODE -ne $null -and $LASTEXITCODE -ne 0) {
        throw "$Name failed with exit code $LASTEXITCODE."
    }
}

try {
    # -----------------------------------------------------------------------
    # 0. Activate the virtual environment
    # -----------------------------------------------------------------------
    $activate = Join-Path $VenvPath "Scripts/Activate.ps1"
    if (-not (Test-Path $activate)) {
        throw "Virtual environment not found at '$activate'. Create it and pip install -r requirements.txt."
    }
    Write-Host "Activating virtual environment: $VenvPath" -ForegroundColor DarkGray
    . $activate

    # -----------------------------------------------------------------------
    # 1. Provision infrastructure
    # -----------------------------------------------------------------------
    if (-not $SkipAzdUp) {
        Invoke-Step "azd up (provision + deploy)" { azd up --no-prompt }
    }
    else {
        Write-Host "Skipping azd up (-SkipAzdUp)." -ForegroundColor Yellow
    }

    # -----------------------------------------------------------------------
    # 2. Refresh .env from azd outputs (env vars the python scripts read)
    # -----------------------------------------------------------------------
    Invoke-Step "Refresh .env from azd outputs" {
        azd env get-values | Out-File -FilePath ".env" -Encoding utf8
    }

    # Load the refreshed values into the current process so the upload step
    # (which uses az/azd context) and any inline checks can see them.
    $envValues = @{}
    Get-Content ".env" | ForEach-Object {
        if ($_ -match '^\s*([^#=]+)=(.*)$') {
            $key = $matches[1].Trim()
            $val = $matches[2].Trim().Trim('"')
            $envValues[$key] = $val
            Set-Item -Path "Env:$key" -Value $val
        }
    }

    # -----------------------------------------------------------------------
    # 3. Upload raw KB documents to the blob container
    # -----------------------------------------------------------------------
    if (-not $SkipDocUpload) {
        $blobEndpoint = $envValues["AZURE_STORAGE_BLOB_ENDPOINT"]
        $container = $envValues["AZURE_STORAGE_CONTAINER_NAME"]
        if (-not $blobEndpoint -or -not $container) {
            throw "AZURE_STORAGE_BLOB_ENDPOINT / AZURE_STORAGE_CONTAINER_NAME missing from .env. Did azd up succeed?"
        }
        # Derive the account name from the blob endpoint: https://<acct>.blob.core.windows.net/
        $accountName = ([uri]$blobEndpoint).Host.Split('.')[0]

        if (-not (Test-Path $KbDocsPath)) {
            throw "KB documents path '$KbDocsPath' not found. Add .json/.md/.txt/.pdf docs or pass -KbDocsPath."
        }
        $docCount = @(Get-ChildItem -Path $KbDocsPath -Recurse -File -Include *.json, *.md, *.txt, *.pdf).Count
        if ($docCount -eq 0) {
            Write-Host "No .json/.md/.txt/.pdf documents in '$KbDocsPath'; the index will be empty." -ForegroundColor Yellow
        }
        else {
            Invoke-Step "Upload $docCount KB documents to '$container'" {
                az storage blob upload-batch `
                    --account-name $accountName `
                    --destination $container `
                    --source $KbDocsPath `
                    --auth-mode login `
                    --overwrite
            }
        }
    }
    else {
        Write-Host "Skipping document upload (-SkipDocUpload)." -ForegroundColor Yellow
    }

    # -----------------------------------------------------------------------
    # 4. Data-plane provisioning scripts (order matters)
    # -----------------------------------------------------------------------
    Invoke-Step "provision_memory.py"        { python (Join-Path $scriptDir "provision_memory.py") }
    Invoke-Step "provision_search_index.py"  { python (Join-Path $scriptDir "provision_search_index.py") }
    Invoke-Step "ingest_large_docs.py"       { python (Join-Path $scriptDir "ingest_large_docs.py") }
    Invoke-Step "provision_knowledgebase.py" { python (Join-Path $scriptDir "provision_knowledgebase.py") }

    Write-Host "`nProvisioning complete." -ForegroundColor Green
}
finally {
    Pop-Location
}
