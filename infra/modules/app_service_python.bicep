@description('Location for the App Service resources')
param location string

@description('Base name used to build resource names')
param namePrefix string

@description('Name of the shared App Service plan for the AG-UI backend')
param appServicePlanName string = 'foundry-demo-plan'

@description('Resource ID of the shared Linux App Service plan used by both web apps')
param serverFarmId string

@description('Name of the Linux App Service that hosts the AG-UI backend')
param webAppName string = 'foundry-demo-agui-001'

@description('Azd service tag required so azd can identify the App Service resource for deploy/publish actions')
param azdServiceName string = 'agui-translator'

@description('Name of the Azure AI Services account used by the backend')
param cognitiveServicesAccountName string

@description('Storage account name if the backend is given blob access for citations or uploads')
param storageAccountName string = ''

@description('Whether to enable system-assigned managed identity for the app')
param enableSystemAssignedIdentity bool = true

@description('Set false to skip role assignments if they already exist')
param createRoleAssignments bool = false

@description('Existing Cognitive Services OpenAI User assignment at account scope to reuse, if already created')
param existingOpenAiUserRoleAssignmentId string = ''

@description('Existing Storage Blob Data Contributor assignment at storage scope to reuse, if already created')
param existingStorageBlobDataContributorRoleAssignmentId string = ''

@description('Runtime stack for the AG-UI backend')
param linuxFxVersion string = 'PYTHON|3.12'

@description('Startup command for the backend')
param appCommandLine string = 'uvicorn app_agui:app --host 0.0.0.0 --port 8090'

@description('URL of the upstream Foundry or APIM endpoint the backend calls')
param upstreamBaseUrl string

@description('Model name expected by the upstream responses endpoint')
param upstreamModel string = 'oexcelerateWorkflow'

@description('API version expected by the upstream Responses endpoint')
param upstreamApiVersion string = 'v1'

@description('Entra scope for the managed identity token')
param upstreamScope string = 'https://ai.azure.com/.default'

@description('List of allowed browser origins for CORS')
param allowedOrigins string = 'http://localhost:3000,http://127.0.0.1:3000'

resource aiServicesAccount 'Microsoft.CognitiveServices/accounts@2026-05-01' existing = {
  name: cognitiveServicesAccountName
}

resource storageAccount 'Microsoft.Storage/storageAccounts@2026-04-01' existing = if (!empty(storageAccountName)) {
  name: storageAccountName
}

resource webApp 'Microsoft.Web/sites@2023-01-01' = {
  name: webAppName
  location: location
  tags: {
    'azd-service-name': azdServiceName
  }
  kind: 'app,linux'
  identity: enableSystemAssignedIdentity ? {
    type: 'SystemAssigned'
  } : null
  properties: {
    serverFarmId: serverFarmId
    httpsOnly: true
    siteConfig: {
      linuxFxVersion: linuxFxVersion
      appCommandLine: appCommandLine
      ftpsState: 'FtpsOnly'
      minTlsVersion: '1.2'
      http20Enabled: false
      alwaysOn: true
      use32BitWorkerProcess: false
      appSettings: [
        {
          name: 'WEBSITES_PORT'
          value: '8090'
        }
        {
          name: 'PORT'
          value: '8090'
        }
        {
          name: 'SCM_DO_BUILD_DURING_DEPLOYMENT'
          value: 'true'
        }
        {
          name: 'COMPRESS_DESTINATION_DIR'
          value: 'false'
        }
        {
          name: 'AGUI_PATH'
          value: '/oexcelerate'
        }
        {
          name: 'AGUI_UPSTREAM_BASE_URL'
          value: upstreamBaseUrl
        }
        {
          name: 'AGUI_UPSTREAM_MODEL'
          value: upstreamModel
        }
        {
          name: 'AGUI_UPSTREAM_API_VERSION'
          value: upstreamApiVersion
        }
        {
          name: 'AGUI_UPSTREAM_SCOPE'
          value: upstreamScope
        }
        {
          name: 'ALLOWED_ORIGINS'
          value: allowedOrigins
        }
      ]
    }
  }
}

var openAiUserRoleId = '5e0bd9bd-7b93-4f28-af87-19fc36ad61bd'
var storageBlobDataContributorRoleId = 'ba92f5b4-2d11-453d-a403-e96b0029c9fe'

resource openAiUserRoleAssignment 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (createRoleAssignments && empty(existingOpenAiUserRoleAssignmentId)) {
  scope: aiServicesAccount
  name: guid(aiServicesAccount.id, webApp.id, openAiUserRoleId)
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', openAiUserRoleId)
    principalId: webApp.identity.principalId
    principalType: 'ServicePrincipal'
  }
}

resource storageBlobDataContributorRoleAssignment 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (createRoleAssignments && !empty(storageAccountName) && empty(existingStorageBlobDataContributorRoleAssignmentId)) {
  scope: storageAccount
  name: guid(storageAccount.id, webApp.id, storageBlobDataContributorRoleId)
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', storageBlobDataContributorRoleId)
    principalId: webApp.identity.principalId
    principalType: 'ServicePrincipal'
  }
}

output appServicePlanName string = appServicePlanName
output webAppName string = webApp.name
output webAppDefaultHostName string = webApp.properties.defaultHostName
output webAppUrl string = 'https://${webApp.properties.defaultHostName}'
output principalId string = enableSystemAssignedIdentity ? webApp.identity.principalId : ''
output openAiUserRoleAssignmentId string = !empty(existingOpenAiUserRoleAssignmentId) ? existingOpenAiUserRoleAssignmentId : (createRoleAssignments ? openAiUserRoleAssignment.id : '')
output storageBlobDataContributorRoleAssignmentId string = !empty(existingStorageBlobDataContributorRoleAssignmentId) ? existingStorageBlobDataContributorRoleAssignmentId : (createRoleAssignments && !empty(storageAccountName) ? storageBlobDataContributorRoleAssignment.id : '')
