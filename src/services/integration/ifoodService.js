import axios from 'axios';
import sharedPrisma from '../../config/prisma.js';

const prisma = sharedPrisma; // conexão única compartilhada (config/prisma.js)

// Base da API do iFood. IFOOD_API_URL só existe para testes com um servidor simulado.
export const IFOOD_API_URL = process.env.IFOOD_API_URL || 'https://merchant-api.ifood.com.br';

// Credenciais do APP ÚNICO da Azun (aplicativo distribuído cadastrado no Portal do Desenvolvedor iFood).
// Ficam só no .env do backend — nunca no banco, nunca no front.
export const credenciaisAppAzun = () => ({
    clientId: process.env.IFOOD_CLIENT_ID || '',
    clientSecret: process.env.IFOOD_CLIENT_SECRET || ''
});
export const appAzunConfigurado = () => {
    const { clientId, clientSecret } = credenciaisAppAzun();
    return Boolean(clientId && clientSecret);
};

const form = (obj) => {
    const p = new URLSearchParams();
    Object.entries(obj).forEach(([k, v]) => { if (v !== undefined && v !== null) p.append(k, String(v)); });
    return p;
};

// Pede um token ao iFood. grantType: client_credentials | authorization_code | refresh_token
export const pedirToken = async (campos) => {
    const { data } = await axios.post(`${IFOOD_API_URL}/authentication/v1.0/oauth/token`, form(campos), {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        timeout: 15000
    });
    return data; // { accessToken, refreshToken?, expiresIn }
};

// 🚀 Token válido da loja. Regra de homologação do iFood: renovar só quando expirar.
export const getValidIfoodToken = async (tenantId) => {
    const authData = await prisma.ifoodAuth.findFirst({ where: { id_tenant: tenantId } });
    if (!authData) throw new Error('Loja não está integrada ao iFood.');

    if (authData.expiresIn > new Date()) return authData.accessToken;

    try {
        let resposta;
        if (authData.tipo_app === 'DISTRIBUIDO') {
            const { clientId, clientSecret } = credenciaisAppAzun();
            if (!clientId || !clientSecret) throw new Error('App iFood da Azun não configurado no servidor.');
            resposta = await pedirToken({ grantType: 'refresh_token', clientId, clientSecret, refreshToken: authData.refreshToken });
        } else {
            resposta = await pedirToken({ grantType: 'client_credentials', clientId: authData.clientId, clientSecret: authData.clientSecret });
        }

        const novaExpiracao = new Date(Date.now() + (Number(resposta.expiresIn) || 3600) * 1000);
        await prisma.ifoodAuth.update({
            where: { id: authData.id },
            data: {
                accessToken: resposta.accessToken,
                refreshToken: resposta.refreshToken || authData.refreshToken,
                expiresIn: novaExpiracao,
                updatedAt: new Date(),
                ultimo_erro: null
            }
        });
        return resposta.accessToken;
    } catch (error) {
        const msg = error.response?.data?.error?.message || error.message;
        console.error(`❌ [iFood] Falha ao renovar token (tenant ${tenantId}):`, msg);
        await prisma.ifoodAuth.update({
            where: { id: authData.id },
            data: { ultimo_erro: 'O iFood recusou a renovação do acesso. Conecte a loja de novo.' }
        }).catch(() => {});
        throw new Error('O acesso ao iFood expirou ou foi revogado. Conecte a loja de novo em Integrações → iFood.');
    }
};

// Cliente HTTP já autenticado para a loja
export const ifoodApi = async (tenantId) => {
    const authData = await prisma.ifoodAuth.findFirst({ where: { id_tenant: tenantId } });
    if (!authData) throw new Error('Loja não está integrada ao iFood.');
    const token = await getValidIfoodToken(tenantId);
    const http = axios.create({
        baseURL: IFOOD_API_URL,
        timeout: 20000,
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }
    });
    return { http, merchantId: authData.merchantId, token, authData };
};

// Mensagem de erro do iFood em português simples
export const erroIfood = (error, padrao = 'O iFood recusou a operação.') => {
    const d = error?.response?.data;
    const msg = d?.message || d?.error?.message || d?.errorMessage || (typeof d === 'string' && !d.includes('<') ? d : null);
    return msg ? `${padrao} (${msg})` : padrao;
};

// 🚀 Catálogo principal da loja (usado pela sincronização de produtos)
export const getMerchantCatalog = async (tenantId) => {
    const { http, merchantId, token } = await ifoodApi(tenantId);
    try {
        const { data } = await http.get(`/catalog/v1.0/merchants/${merchantId}/catalogs`);
        if (data && data.length > 0) return { catalogId: data[0].catalogId, merchantId, token };
        throw new Error('Nenhum catálogo encontrado no iFood para esta loja.');
    } catch (error) {
        console.error('❌ Erro ao buscar catálogo:', error.response?.data || error.message);
        throw new Error('Falha ao comunicar com o Catálogo do iFood.');
    }
};
