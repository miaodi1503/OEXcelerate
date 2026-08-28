@description('Name of the AI Foundry account (AI Services)')
param accountName string

@description('Name of the AI Foundry project')
param projectName string

@description('Location for all resources')
param location string

@description('Name for the model deployment')
param modelDeploymentName string = 'gpt-5.6-luna'

@description('Capacity in thousands of tokens per minute (TPM)')
param modelCapacity int = 150

@description('Principal ID (object ID) to grant the Foundry User role on the project. Use your own identity for local dev or the container Managed Identity in production.')
param principalId string = ''

@description('Principal type for the role assignment (User, ServicePrincipal, etc.)')
@allowed([
  'User'
  'Group'
  'ServicePrincipal'
])
param principalType string = 'User'

@description('Create RBAC role assignments from this module. Set false when assignments already exist.')
param createRoleAssignments bool = false

@description('Existing Foundry User role assignment resource ID at project scope. When provided, reuse it and skip creation.')
param existingFoundryUserRoleAssignmentId string = ''

@description('Existing Cognitive Services OpenAI User role assignment resource ID for the project identity at account scope. When provided, reuse it and skip creation.')
param existingProjectOpenAiUserRoleAssignmentId string = ''

@description('Existing Storage Blob Data Contributor role assignment resource ID at storage account scope. When provided, reuse it and skip creation.')
param existingStorageBlobDataContributorRoleAssignmentId string = ''

@description('Name of the Storage account to provision for raw KB documents')
param storageAccountName string

@description('Name of the blob container that holds raw KB documents')
param blobContainerName string = 'kb-documents'

@description('Tags to apply to resources')
param tags object = {}

// ---------------------------------------------------------------------------
// AI Foundry account (AI Services)
// ---------------------------------------------------------------------------

resource aiServices 'Microsoft.CognitiveServices/accounts@2026-05-01' = {
  name: accountName
  location: location
  tags: tags
  kind: 'AIServices'
  sku: {
    name: 'S0'
  }
  identity: {
    type: 'SystemAssigned'
  }
  properties: {
    customSubDomainName: accountName
    allowProjectManagement: true
    publicNetworkAccess: 'Enabled'
    networkAcls: {
      defaultAction: 'Allow'
      ipRules: []
      virtualNetworkRules: []
    }
  }
}

// ---------------------------------------------------------------------------
// AI Foundry Project
// ---------------------------------------------------------------------------

resource project 'Microsoft.CognitiveServices/accounts/projects@2026-05-01' = {
  parent: aiServices
  name: projectName
  location: location
  tags: tags
  identity: {
    type: 'SystemAssigned'
  }
  properties: {}
}

// ---------------------------------------------------------------------------
// Model deployment
// ---------------------------------------------------------------------------

resource modelDeployment 'Microsoft.CognitiveServices/accounts/deployments@2026-05-01' = {
  parent: aiServices
  name: modelDeploymentName
  sku: {
    name: 'GlobalStandard'
    capacity: modelCapacity
  }
  properties: {
    model: {
      format: 'OpenAI'
      name: modelDeploymentName
      version: '2026-07-09'
    }
  }
}

// ---------------------------------------------------------------------------
// Storage account + container for raw KB documents (Foundry IQ source-of-truth)
// ---------------------------------------------------------------------------

resource storageAccount 'Microsoft.Storage/storageAccounts@2026-04-01' = {
  name: storageAccountName
  location: location
  tags: tags
  kind: 'StorageV2'
  sku: {
    name: 'Standard_LRS'
  }
  properties: {
    allowBlobPublicAccess: false
    allowSharedKeyAccess: false
    minimumTlsVersion: 'TLS1_2'
    // Public network access is required so the one-time KB document upload
    // (az storage blob upload-batch, run from the dev machine over the
    // internet) can reach the account. RBAC + AAD ('login' auth) still gates
    // all data-plane access; shared-key/anonymous access remain disabled.
    publicNetworkAccess: 'Enabled'
    networkAcls: {
      defaultAction: 'Allow'
      bypass: 'AzureServices'
    }
  }
}

resource blobService 'Microsoft.Storage/storageAccounts/blobServices@2026-04-01' = {
  parent: storageAccount
  name: 'default'
}

resource kbContainer 'Microsoft.Storage/storageAccounts/blobServices/containers@2026-04-01' = {
  parent: blobService
  name: blobContainerName
  properties: {
    publicAccess: 'None'
  }
}

// ---------------------------------------------------------------------------
// RBAC: Foundry User on the project scope
// Covers provisioning the memory store and reading/writing memories.
// ---------------------------------------------------------------------------

@description('Built-in role definition ID for "Foundry User"')
var foundryUserRoleId = '53ca6127-db72-4b80-b1b0-d745d6d5456d'

@description('Built-in role definition ID for "Cognitive Services OpenAI User"')
var openAiUserRoleId = '5e0bd9bd-7b93-4f28-af87-19fc36ad61bd'

@description('Built-in role definition ID for "Storage Blob Data Contributor"')
var storageBlobDataContributorRoleId = 'ba92f5b4-2d11-453d-a403-e96b0029c9fe'

resource foundryUserRoleAssignment 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (createRoleAssignments && !empty(principalId) && empty(existingFoundryUserRoleAssignmentId)) {
  scope: project
  name: guid(project.id, principalId, foundryUserRoleId)
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', foundryUserRoleId)
    principalId: principalId
    principalType: principalType
  }
}

// Grant the project's managed identity access to the account's model deployments.
// The memory store runs under the project identity and calls the embedding
// deployment to vectorize search queries; without this it fails to authenticate.
// Grants runtime IQ reads under the project identity
resource projectOpenAiUserRoleAssignment 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (createRoleAssignments && empty(existingProjectOpenAiUserRoleAssignmentId)) {
  scope: aiServices
  name: guid(aiServices.id, project.id, openAiUserRoleId)
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', openAiUserRoleId)
    principalId: project.identity.principalId
    principalType: 'ServicePrincipal'
  }
}

// Grant the provisioning identity upload + read on the KB documents container.
// One-time demo upload pushes raw docs to blob, then provision/provision_search_index.py
// reads them back to embed and index.
resource storageBlobDataContributorRole 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (createRoleAssignments && !empty(principalId) && empty(existingStorageBlobDataContributorRoleAssignmentId)) {
  scope: storageAccount
  name: guid(storageAccount.id, principalId, storageBlobDataContributorRoleId)
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', storageBlobDataContributorRoleId)
    principalId: principalId
    principalType: principalType
  }
}

// ---------------------------------------------------------------------------
// Outputs
// ---------------------------------------------------------------------------

output accountName string = aiServices.name
output accountId string = aiServices.id
output accountEndpoint string = aiServices.properties.endpoint
output projectName string = project.name
output projectId string = project.id
var projectEndpointUrl = 'https://${aiServices.name}.services.ai.azure.com/api/projects/${project.name}'
output projectEndpoint string = projectEndpointUrl
output openAiEndpoint string = 'https://${aiServices.name}.openai.azure.com/openai/v1/'
output agentResponsesEndpoint string = '${projectEndpointUrl}/agents/oexcelerate-workflow/endpoint/protocols/openai/responses?api-version=v1'
output projectPrincipalId string = project.identity.principalId
output modelDeploymentName string = modelDeployment.name
output storageAccountName string = storageAccount.name
output blobEndpoint string = storageAccount.properties.primaryEndpoints.blob
output blobContainerName string = kbContainer.name
output foundryUserRoleAssignmentId string = !empty(existingFoundryUserRoleAssignmentId) ? existingFoundryUserRoleAssignmentId : (createRoleAssignments && !empty(principalId) ? foundryUserRoleAssignment.id : '')
output projectOpenAiUserRoleAssignmentId string = !empty(existingProjectOpenAiUserRoleAssignmentId) ? existingProjectOpenAiUserRoleAssignmentId : (createRoleAssignments ? projectOpenAiUserRoleAssignment.id : '')
output storageBlobDataContributorRoleAssignmentId string = !empty(existingStorageBlobDataContributorRoleAssignmentId) ? existingStorageBlobDataContributorRoleAssignmentId : (createRoleAssignments && !empty(principalId) ? storageBlobDataContributorRole.id : '')