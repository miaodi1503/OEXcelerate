@description('Location for the App Service resources')
param location string

@description('Base name used to build resource names')
param namePrefix string

@description('Name of the shared App Service plan for the UI app')
param appServicePlanName string = 'foundry-demo-plan'

@description('Resource ID of the shared Linux App Service plan used by both web apps')
param serverFarmId string

@description('Name of the Linux App Service that hosts the UI Node app')
param webAppName string = 'foundry-demo-ui-001'

@description('Azd service tag required so azd can identify the App Service resource for deploy/publish actions')
param azdServiceName string = 'ui'

@description('Storage account name used for UI uploads and citation previews')
param storageAccountName string

@description('Storage account blob endpoint used for UI uploads and citation previews')
param storageAccountUrl string

@description('Default blob container used for UI uploads')
param storageContainerName string

@description('Whether to enable system-assigned managed identity for the app')
param enableSystemAssignedIdentity bool = true

@description('Set false to skip role assignments if they already exist')
param createRoleAssignments bool = false

@description('Existing Storage Blob Data Contributor assignment at storage-scope to reuse, if already created')
param existingStorageBlobDataContributorRoleAssignmentId string = ''

@description('Runtime stack for the UI web app')
param linuxFxVersion string = 'NODE|22-lts'

@description('Application startup command for the UI web app')
param appCommandLine string = 'NODE_ENV=production npm start'

@description('Upstream AG-UI endpoint the BFF proxies to')
param upstreamAguiUrl string

@description('Whether Entra auth is enabled for the BFF')
param authEnabled bool = false

@description('Public origin of the UI app used for callback URL construction')
param publicOrigin string = ''

@description('Storage auth mode used by the BFF')
param storageAuthMode string = 'managed_identity'

@description('Optional comma-separated allowlist of blob containers the UI may write to')
param allowedStorageContainers string = ''

resource storageAccount 'Microsoft.Storage/storageAccounts@2026-04-01' existing = {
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
      appSettings: [
        {
          name: 'WEBSITES_PORT'
          value: '8080'
        }
        {
          name: 'PORT'
          value: '8080'
        }
        {
          name: 'SCM_DO_BUILD_DURING_DEPLOYMENT'
          value: 'true'
        }
        {
          name: 'UPSTREAM_AGUI_URL'
          value: upstreamAguiUrl
        }
        {
          name: 'AUTH_ENABLED'
          value: string(authEnabled)
        }
        {
          name: 'PUBLIC_ORIGIN'
          value: publicOrigin
        }
        {
          name: 'AZURE_STORAGE_ACCOUNT_NAME'
          value: storageAccountName
        }
        {
          name: 'AZURE_STORAGE_ACCOUNT_URL'
          value: storageAccountUrl
        }
        {
          name: 'AZURE_STORAGE_CONTAINER_NAME'
          value: storageContainerName
        }
        {
          name: 'AZURE_STORAGE_AUTH_MODE'
          value: storageAuthMode
        }
        {
          name: 'AZURE_STORAGE_ALLOWED_CONTAINERS'
          value: allowedStorageContainers
        }
      ]
    }
  }
}

var storageBlobDataContributorRoleId = 'ba92f5b4-2d11-453d-a403-e96b0029c9fe'

resource storageBlobDataContributorRoleAssignment 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (createRoleAssignments && empty(existingStorageBlobDataContributorRoleAssignmentId)) {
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
output storageBlobDataContributorRoleAssignmentId string = !empty(existingStorageBlobDataContributorRoleAssignmentId) ? existingStorageBlobDataContributorRoleAssignmentId : (createRoleAssignments ? storageBlobDataContributorRoleAssignment.id : '')
