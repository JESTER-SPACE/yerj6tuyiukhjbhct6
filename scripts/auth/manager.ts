import { worker } from '../worker'
import { WorkerConfig, ResolverArgs } from '../utils/types'
import { CookieStore } from '../worker/cookie'
import { save } from './utils/save'
let keys = process.env.Creds!
const tokens = JSON.parse(keys)
const auths = JSON.parse(process.env.Auths!)
const authGroups: Record<string, string[]> = {}
let personalAccessTokens: { [username: string]: { accessToken?: string | undefined }[] } = {}
let usernames: string[] = []

const commonHeaders = {
    "Accept": 'application/graphql-response+json,application/json;q=0.9',
    "Content-Type": 'application/json',
    "Origin": 'https://publish.buffer.com',
    "Referer": 'https://publish.buffer.com/',
    "x-buffer-client-id": 'webapp-publishing',
    "x-buffer-client-name": 'webapp-publishing',
    "x-buffer-client-version": 'b905f56',
    "x-buffer-feature-flags": 'geid-publish-board-view=off,show-mocking-devtool=off,is-buffer-team=off,composer-get-post-graphql=off,home-blog-carousel=on,templates-refresh=on,publish-filters-revamp=off,geid-channel-agnostic-draft=on,geid-home-value-led-empty-state=ineligible,start-page-migration-wizard=off,insights-announcement-modal=on,public-graphql-api-modal=on,native-support-form=on,move-beacon-to-help-menu=off,geid-feature-specific-trial=off,geid-set-my-posting-schedule=on,channel-connection-permission-warning=off,geid-monthly-to-annual=ineligible,ig-login-refresh-banner=on,beacon-web-widget=on,geid-cet-dms-tab=off,geid-content-item-collaboration-notes=on,board-view-contents-query=off,apollo-retry-disabled=off'
}

const getAuthTokenConfig: WorkerConfig = {
    urls: {},
    requestConfig: {
        headers: {
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8"
        },
        maxRedirects: 2
    },
    resolverAction: async ({ key, url }: ResolverArgs) => {
        const cookieStore = new CookieStore({ storeId: key, url: url })
        const cookies = cookieStore.get({ parse: true })

        if (!cookies || !Object.keys(cookies).includes("buffer_access_token")) {
            throw new Error("Access Token Not Found");
        }
    }

}

const revokeAuthTokenConfig: WorkerConfig = {
    urls: {},
    requestConfig: {
        headers: commonHeaders,
        method: "POST",
        responseType: "json",
    }
}


const getAccessTokensConfig: WorkerConfig = {
    urls: {},
    requestConfig: {
        headers: commonHeaders,
        method: "POST",
        responseType: "json",
        body: "{\"operationName\":\"getPersonalAccessTokens\",\"variables\":{},\"extensions\":{\"clientLibrary\":{\"name\":\"@apollo/client\",\"version\":\"4.2.6\"}},\"query\":\"query getPersonalAccessTokens {\\n  personalAccessTokens {\\n    accessTokens {\\n      accessToken\\n      clientId\\n      name\\n      generatedAt\\n      expiresAt\\n      scopes\\n      __typename\\n    }\\n    maxTokens\\n    __typename\\n  }\\n}\"}"
    }
}

const createAccesssTokenConfig: WorkerConfig = {
    urls: {},
    requestConfig: {
        headers: commonHeaders,
        method: "POST",
        responseType: "json",
        body: '{"operationName":"generatePersonalAccessToken","variables":{"input":{"scopes":["account:read","account:write","channels:write","notes:read","notes:write","posts:read","posts:write","ideas:read","ideas:write","snippets:read","snippets:write","insights:read","engagements:read","engagements:write"],"expiresIn":2592000}},"extensions":{"clientLibrary":{"name":"@apollo/client","version":"4.2.6"}},"query":"mutation generatePersonalAccessToken($input: GeneratePersonalAccessTokenInput\u0021) {\\n  generatePersonalAccessToken(input: $input) {\\n    ... on GeneratePersonalAccessTokenSuccess {\\n      personalAccessToken {\\n        accessToken\\n        clientId\\n        name\\n        generatedAt\\n        expiresAt\\n        scopes\\n        __typename\\n      }\\n      __typename\\n    }\\n    ... on InvalidInputError {\\n      message\\n      __typename\\n    }\\n    __typename\\n  }\\n}"}'
    }
}

function sortAuth() {
    for (const username in auths.manager) {
        const token: string = auths.manager[username]


        if (username === 'opinion.arena_instagram') {
            if (!authGroups[token]) {
                authGroups[token] = []
            }
            authGroups[token].push(username)
        }
    }
}


async function hydrateCookieStore() {
    for (const auth in authGroups) {
        const username = authGroups[auth][0]
        const cookie = `${auth};domain=.buffer.com;path=/`
        usernames.push(username)
        const cookieStore = new CookieStore({ storeId: username, url: 'https://buffer.com/' })
        cookieStore.set([cookie])
    }
}

async function createAccesssToken() {
    console.log('CREATING ACCESS TOKEN ...')

    const newkeys: Record<string, string> = {}
    for (let i = 0; i < usernames.length; i++) {
        const username = usernames[i];
        createAccesssTokenConfig.urls[username] = 'https://graph.buffer.com/?_o=generatePersonalAccessToken'
    }

    const authCreate = await worker(createAccesssTokenConfig) as {
        [username: string]: { data?: { generatePersonalAccessToken?: { personalAccessToken?: { accessToken?: string } } } }
    }

    for (const username in authCreate) {
        const accessToken = authCreate[username].data?.generatePersonalAccessToken?.personalAccessToken?.accessToken
        if (!accessToken) {
            console.log(authCreate);
            throw new Error(`UNEXPECTED VALUE Recived AS ACCESS TOKEN FOR ${username.toUpperCase()}`);
        }
        for (const key in authGroups) {
            const usernames = authGroups[key]

            if (usernames.includes(username)) {
                for (let i = 0; i < usernames.length; i++) {
                    const username = usernames[i];
                    newkeys[username] = accessToken
                }
            } else {
                newkeys[username] = accessToken
            }
        }
        // keys = keys.replaceAll(tokens[username], accessToken)
    }
    return JSON.stringify(newkeys)
}


let revokeWorkIndex = 0

async function revokeAccesssToken({ accessToken, user }: { accessToken?: string, user?: string }) {
    const username = user || usernames[revokeWorkIndex]
    const token = accessToken || tokens[username]

    if (revokeAuthTokenConfig.requestConfig) {
        revokeAuthTokenConfig.requestConfig.body = `{"operationName":"revokePersonalAccessToken","variables":{"input":{"accessToken":"${token}"}},"extensions":{"clientLibrary":{"name":"@apollo/client","version":"4.2.6"}},"query":"mutation revokePersonalAccessToken($input: RevokePersonalAccessTokenInput\u0021) {\\n  revokePersonalAccessToken(input: $input) {\\n    ... on RevokePersonalAccessTokenSuccess {\\n      active\\n      __typename\\n    }\\n    ... on InvalidInputError {\\n      message\\n      __typename\\n    }\\n    __typename\\n  }\\n}"}`
        revokeAuthTokenConfig.urls[username] = 'https://graph.buffer.com/?_o=revokePersonalAccessToken'
    }


    const authRevoke = await worker(revokeAuthTokenConfig)
    console.log(authRevoke[username]);

    console.log(usernames);

    if (accessToken && user) {
        return
    }
    revokeWorkIndex++

    if (revokeWorkIndex < usernames.length) {
        return await revokeAccesssToken({})
    }
}

async function getAccessTokens() {
    console.log('GETTING ACCESS TOKEN ...')

    type AccessToken = {
        data?: {
            personalAccessTokens?: {
                accessTokens?: {
                    accessToken?: string
                }[]
            }
        }, error?: {}
    }

    for (let i = 0; i < usernames.length; i++) {
        const username = usernames[i]
        if (getAccessTokensConfig.urls) {
            getAccessTokensConfig.urls[username] = 'https://graph.buffer.com/?_o=getPersonalAccessTokens'
        }
    }

    const response = await worker(getAccessTokensConfig)

    for (const username in response) {
        const accessTokens: AccessToken = response[username]
        const tokens = accessTokens.data?.personalAccessTokens?.accessTokens

        if (tokens && tokens.length) {
            personalAccessTokens[username] = tokens
        } else {
            personalAccessTokens[username] = []
        }

        if (accessTokens?.error) {
            throw accessTokens?.error
        }
    }
}

async function revokeAllAccessTokens() {
    console.log('REVOKING ACCESS TOKEN ...');

    for (let j = 0; j < usernames.length; j++) {
        const username = usernames[j];
        const accessTokens: { accessToken?: string }[] = personalAccessTokens[username]
        console.log(accessTokens);

        if (accessTokens) {
            for (let i = 0; i < accessTokens.length; i++) {
                const { accessToken } = accessTokens[i];
                await revokeAccesssToken({ accessToken: accessToken, user: username })
            }
        }
    }
}

async function runGetAuthToken() {
    for (let i = 0; i < usernames.length; i++) {
        const username = usernames[i]
        if (getAuthTokenConfig.urls) {
            getAuthTokenConfig.urls[username] = 'https://callbacks.buffer.com/auth/oidc/authorize'
        }
    }

    await worker(getAuthTokenConfig)
}


async function auth() {
    sortAuth()
    hydrateCookieStore()
    console.log(authGroups);
    // const k = '{"manager":{"_pulsepointmedia_instagram":"_oidc_session=HzO33BSEAbjRSWUgOdNzIMVf6Owx9dHnk5ubrrK702Q","opinionspace_1_youtube":"_oidc_session=sCWDNE9rvxakCRvAUx3dqkNyhcrDwQtv0VMyACUlC2Q","verdictmedia.1_youtube":"_oidc_session=sCWDNE9rvxakCRvAUx3dqkNyhcrDwQtv0VMyACUlC2Q","verdictmedia_1_instagram":"_oidc_session=WMw_5nqJhAFYXslG3EZHj6mu3EyXbrvcJ2-OLcNQDvJ","pulsepointmedia.1_youtube":"_oidc_session=WMw_5nqJhAFYXslG3EZHj6mu3EyXbrvcJ2-OLcNQDvJ","Civicpulseconner_instagram":"_oidc_session=5gy5tf6zAMM5cPp7SFRI9l928Yt4OygzZHnFCc85gvF","polispace.1_youtube":"_oidc_session=8rms5pZJPwM8_tzpSTz6AVK0ldQjhXPS2lJcHON5w6e","opinion.arena_instagram":"_oidc_session=iOcEUyKcvT8sZPPYd72zBDPWbnmyLbtzcf52pSoYf-Z"}}'
    // await save({ secretNameMap: { CREDS: k } })
    console.log(usernames);

    // await runGetAuthToken()
    // await getAccessTokens()
    // await revokeAllAccessTokens()
    // const newKeys = await createAccesssToken()
    // console.log(newKeys);

    // await save({ secretNameMap: { CREDS: newKeys } })
    console.log('MANAGER AUTH PIPELINE SUCESSFULLY EXECUTED');
}

export default auth