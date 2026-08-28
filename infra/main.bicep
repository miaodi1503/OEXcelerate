targetScope = 'resourceGroup'

@description('Location for all resources')
param location string = resourceGroup().location

@description('Name prefix for all resources')
param namePrefix string = 'foundry-demo'

@description('Name of the AI Foundry account (AI Services)')
param accountName string = '${namePrefix}-account-${uniqueString(resourceGroup().id)}'

@description('Name of the AI Foundry project')
param projectName string = '${namePrefix}-project'

@description('Name of the model deployment')
param modelDeploymentName string = 'gpt-5.6-luna'

@description('Main model capacity (thousands of tokens per minute)')
param modelCapacity int = 150

@description('Principal ID (object ID) to grant Azure AI User on the project. Run: az ad signed-in-user show --query id -o tsv')
param principalId string = ''

@description('Principal type for the role assignment')
@allowed([
  'User'
  'Group'
  'ServicePrincipal'
])
param principalType string = 'User'

@description('Create RBAC role assignments from this template. Disable when roles are pre-provisioned to avoid RoleAssignmentExists.')
param createRoleAssignments bool = false

@description('Existing Foundry User role assignment resource ID. If set, template reuses it and does not create a new assignment.')
param existingFoundryUserRoleAssignmentId string = ''

@description('Existing project OpenAI User role assignment resource ID. If set, template reuses it and does not create a new assignment.')
param existingProjectOpenAiUserRoleAssignmentId string = ''

@description('Existing Storage Blob Data Contributor role assignment resource ID. If set, template reuses it and does not create a new assignment.')
param existingStorageBlobDataContributorRoleAssignmentId string = ''

@description('Name of the Storage account that holds raw KB documents')
param storageAccountName string = take(toLower(replace('${namePrefix}kb${uniqueString(resourceGroup().id)}', '-', '')), 24)

@description('Name of the blob container that holds raw KB documents')
param blobContainerName string = 'kb-documents'

@description('Name of the Azure Container Registry for hosted-agent images')
param containerRegistryName string = take(toLower(replace('${namePrefix}acr${uniqueString(resourceGroup().id)}', '-', '')), 50)

@description('Name of the shared Linux App Service plan used by both web apps')
param appServicePlanName string = 'foundry-demo-plan'

@description('Name of the Node UI App Service for the frontend app')
param frontendAppServiceName string = 'foundry-demo-ui-001'

@description('Name of the Python AG-UI backend App Service for the translator')
param aguiBackendAppServiceName string = 'foundry-demo-agui-001'

resource sharedAppServicePlan 'Microsoft.Web/serverfarms@2023-01-01' = {
  name: appServicePlanName
  location: location
  kind: 'linux'
  sku: {
    name: 'B1'
    tier: 'Basic'
  }
  properties: {
    reserved: true
  }
}

module foundry 'modules/foundry.bicep' = {
  name: 'foundry'
  params: {
    accountName: accountName
    projectName: projectName
    location: location
    modelDeploymentName: modelDeploymentName
    modelCapacity: modelCapacity
    principalId: principalId
    principalType: principalType
    createRoleAssignments: createRoleAssignments
    existingFoundryUserRoleAssignmentId: existingFoundryUserRoleAssignmentId
    existingProjectOpenAiUserRoleAssignmentId: existingProjectOpenAiUserRoleAssignmentId
    existingStorageBlobDataContributorRoleAssignmentId: existingStorageBlobDataContributorRoleAssignmentId
    storageAccountName: storageAccountName
    blobContainerName: blobContainerName
  }
}

module containerRegistry 'modules/container_registry.bicep' = {
  name: 'containerRegistry'
  params: {
    containerRegistryName: containerRegistryName
    location: location
    pushPrincipalId: principalId
    pushPrincipalType: principalType
    pullPrincipalId: foundry.outputs.projectPrincipalId
  }
}

module frontendUiAppService 'modules/app_service_node.bicep' = {
  name: 'frontendUiAppService'
  params: {
    location: location
    namePrefix: namePrefix
    webAppName: frontendAppServiceName
    appServicePlanName: appServicePlanName
    serverFarmId: sharedAppServicePlan.id
    azdServiceName: 'ui'
    linuxFxVersion: 'NODE|22-lts'
    appCommandLine: 'NODE_ENV=production npm start'
    storageAccountName: foundry.outputs.storageAccountName
    storageAccountUrl: foundry.outputs.blobEndpoint
    storageContainerName: foundry.outputs.blobContainerName
    upstreamAguiUrl: '${aguiBackendAppService.outputs.webAppUrl}/oexcelerate'
    authEnabled: false
    publicOrigin: 'https://${frontendAppServiceName}.azurewebsites.net'
    storageAuthMode: 'managed_identity'
    allowedStorageContainers: foundry.outputs.blobContainerName
    createRoleAssignments: false
    existingStorageBlobDataContributorRoleAssignmentId: ''
  }
}

module aguiBackendAppService 'modules/app_service_python.bicep' = {
  name: 'aguiBackendAppService'
  params: {
    location: location
    namePrefix: namePrefix
    webAppName: aguiBackendAppServiceName
    appServicePlanName: appServicePlanName
    serverFarmId: sharedAppServicePlan.id
    azdServiceName: 'agui-translator'
    linuxFxVersion: 'PYTHON|3.12'
    appCommandLine: 'uvicorn app_agui:app --host 0.0.0.0 --port 8090'
    cognitiveServicesAccountName: foundry.outputs.accountName
    storageAccountName: foundry.outputs.storageAccountName
    createRoleAssignments: false
    existingOpenAiUserRoleAssignmentId: ''
    existingStorageBlobDataContributorRoleAssignmentId: ''
    upstreamBaseUrl: foundry.outputs.agentResponsesEndpoint
    upstreamModel: 'oexcelerate-workflow'
    upstreamApiVersion: 'v1'
    upstreamScope: 'https://ai.azure.com/.default'
    allowedOrigins: 'https://localhost:5173,http://localhost:5173,http://localhost:3000,http://127.0.0.1:3000'
  }
}

output accountName string = foundry.outputs.accountName
output accountId string = foundry.outputs.accountId
output projectName string = foundry.outputs.projectName
output AZURE_AI_PROJECT_ID string = foundry.outputs.projectId
output FOUNDRY_PROJECT_ENDPOINT string = foundry.outputs.projectEndpoint
output AZURE_FOUNDRY_PROJECT_ENDPOINT string = foundry.outputs.projectEndpoint
output AZURE_OPENAI_ENDPOINT string = foundry.outputs.openAiEndpoint
output AZURE_MODEL_DEPLOYMENT_NAME string = foundry.outputs.modelDeploymentName
output AZURE_OPENAI_DEPLOYMENT string = foundry.outputs.modelDeploymentName
output AZURE_STORAGE_BLOB_ENDPOINT string = foundry.outputs.blobEndpoint
output AZURE_STORAGE_ACCOUNT_URL string = foundry.outputs.blobEndpoint
output AZURE_STORAGE_CONTAINER_NAME string = foundry.outputs.blobContainerName
output AZURE_STORAGE_AUTH_MODE string = 'managed_identity'
output MEMORY_ENABLE string = 'false'
output AZURE_CONTAINER_REGISTRY_ENDPOINT string = containerRegistry.outputs.loginServer
output AZURE_TENANT_ID string = subscription().tenantId
output AGUI_UPSTREAM_BASE_URL string = foundry.outputs.openAiEndpoint
output AGUI_UPSTREAM_API_VERSION string = 'v1'
output AGUI_UPSTREAM_MODEL string = foundry.outputs.modelDeploymentName
output AGUI_UPSTREAM_SCOPE string = 'https://ai.azure.com/.default'
output UI_APP_SERVICE_NAME string = frontendUiAppService.outputs.webAppName
output UI_APP_SERVICE_URL string = frontendUiAppService.outputs.webAppUrl
output UI_APP_SERVICE_DEFAULT_HOST_NAME string = frontendUiAppService.outputs.webAppDefaultHostName
output AGUI_BACKEND_APP_SERVICE_NAME string = aguiBackendAppService.outputs.webAppName
output AGUI_BACKEND_APP_SERVICE_URL string = aguiBackendAppService.outputs.webAppUrl
output AGUI_BACKEND_APP_SERVICE_DEFAULT_HOST_NAME string = aguiBackendAppService.outputs.webAppDefaultHostName
output UI_APP_SERVICE_STORAGE_ROLE_ASSIGNMENT_ID string = frontendUiAppService.outputs.storageBlobDataContributorRoleAssignmentId
output AGUI_BACKEND_OPENAI_ROLE_ASSIGNMENT_ID string = aguiBackendAppService.outputs.openAiUserRoleAssignmentId
output AGUI_BACKEND_STORAGE_ROLE_ASSIGNMENT_ID string = aguiBackendAppService.outputs.storageBlobDataContributorRoleAssignmentId
