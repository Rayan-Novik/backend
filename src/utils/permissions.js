// utils/permissions.js

export const PERMISSIONS = {
    // VENDAS & PEDIDOS
    DASHBOARD_VIEW: 'Visualizar Dashboard Principal',
    PDV_ACCESS: 'Acessar Caixa/PDV',
    PDV_MESAS: 'Operar Mesas & Comandas',
    PDV_SALAO: 'Gerenciar Ambientes do Salão',
    PDV_AGENDA: 'Visualizar e Operar Agenda',
    PDV_VENDAS: 'Histórico de Vendas do Caixa',
    PDV_CONFIG: 'Acessar Configurações do Caixa (F10)',
    PDV_SANGRIA_SUPRIMENTO: 'Realizar Sangria e Suprimento',
    PDV_CANCELAR_CUPOM: 'Cancelar Venda ou Cupom Fiscal',
    PEDIDOS_VIEW: 'Visualizar Pedidos Online',
    PEDIDOS_MANAGE: 'Despachar / Editar Status de Pedidos',
    CLIENTES_MANAGE: 'Gerenciar Clientes',
    PEDIDOS_CRIAR: 'Criar pedidos (vendedor)',
    PEDIDOS_EDITAR: 'Editar pedidos abertos',
    PEDIDOS_TODOS: 'Ver e editar pedidos de todos os vendedores',
    PEDIDOS_RECEBER: 'Marcar pedido como pago',

    // APP GESTOR (CELULAR)
    GESTOR_APP_ACCESS: 'Entrar no App Gestor (celular)',
    GESTOR_RESUMO: 'App Gestor: resumo de vendas da loja',
    GESTOR_MEUS_PEDIDOS: 'App Gestor: pedidos do vendedor',
    GESTOR_PEDIDOS_ONLINE: 'App Gestor: pedidos online',
    GESTOR_VENDER: 'App Gestor: vender no balcão e usar o caixa',
    GESTOR_MESAS: 'App Gestor: mesas e comandas',
    GESTOR_VENDAS: 'App Gestor: vendas do caixa',
    GESTOR_NOTAS: 'App Gestor: emitir nota fiscal e nota de serviço',
    GESTOR_PRODUTOS: 'App Gestor: produtos',
    GESTOR_ESTOQUE: 'App Gestor: entrada de nota do fornecedor',
    GESTOR_ENTREGAS: 'App Gestor: mapa das entregas',
    GESTOR_EQUIPE: 'App Gestor: equipe',

    // NOTAS FISCAIS
    FISCAL_EMITIR: 'Emitir notas fiscais (NF-e, NFS-e, crédito e débito)',
    FISCAL_CANCELAR: 'Cancelar, corrigir e inutilizar notas fiscais',
    FISCAL_MANAGE: 'Configurar o fiscal (certificado, séries, tributação)',

    // ENTREGAS (já usadas pelas telas e rotas, faltavam aqui e eram apagadas ao salvar o cargo)
    PDV_ENTREGAS_MAPA: 'Visualizar Mapa de Entregas no PDV Desktop',
    ENTREGAS_MAPA_VIEW: 'Visualizar Mapa de Entregas & Radar de Motoboys',
    DRIVER_APP_ACCESS: 'Acesso ao Aplicativo do Entregador',

    // PRODUTOS & ESTOQUE
    PRODUTOS_VIEW: 'Visualizar Lista de Produtos',
    PRODUTOS_MANAGE: 'Criar / Editar / Excluir Produtos',
    ESTOQUE_MANAGE: 'Gerenciar Estoque e Fornecedores',
    AVALIACOES_MANAGE: 'Gerenciar Avaliações de Clientes',

    // MARKETING
    MARKETING_VIEW: 'Visualizar Campanhas e Resultados',
    MARKETING_MANAGE: 'Criar e Gerenciar Campanhas',

    // CAIXA E FINANCEIRO
    FINANCEIRO_VIEW: 'Acessar Auditoria Financeira',
    FINANCEIRO_MANAGE: 'Fazer Sangria/Suprimento no Caixa',
    CONTAS_MANAGE: 'Gerenciar Contas Pagar/Receber',

    // 🟢 RELATÓRIOS (A CHAVE QUE FALTAVA!)
    RELATORIOS_VIEW: 'Visualizar Relatórios e Faturamento',

    // EQUIPE
    EQUIPE_VIEW: 'Visualizar Equipe e Cargos',
    EQUIPE_MANAGE: 'Gerenciar Usuários e Permissões',

    // CONFIGURAÇÕES DA LOJA
    CONFIG_APARENCIA: 'Aparência da Loja',
    CONFIG_DOMINIO: 'Domínio Próprio',
    CONFIG_UNIDADES: 'Unidades Físicas',
    CONFIG_ENVIO: 'Regras de Envio',
    CONFIG_PIX: 'Desconto Pix',
    CONFIG_EMAIL: 'Servidor de E-mail',

    // WHATSAPP
    WHATSAPP_VIEW: 'Visualizar Conversas do WhatsApp',
    WHATSAPP_SEND: 'Enviar Mensagens no WhatsApp',
    WHATSAPP_MANAGE: 'Administrar Integração do WhatsApp',

    // IFOOD
    IFOOD_VIEW: 'Vizualizar as informações do ifood',
    IFOOD_MANAGER: 'Editar/Publicar Produtos & Pedidos',
    IFOOD_SEND: 'Enviar Mensagens para clientes',
    IFOOD_MANAGE: 'Administrar Pedidos & Produtos Ifood',

    // MERCADO LIVRE (***OBS: AINDA PRECISA CONFIGURAR***!!!)
    ML_VIEW: 'Visualizar as Informações do Mercado Livre',
    ML_MANAGER: 'Editar/Publicar Produtos/Pedidos Mercado livre',
    ML_SEND: 'Responder Comentarios & enviar Mensagens para Clientes',

    // INTEGRAÇÕES E API
    CONFIG_GATEWAYS: 'Gateways de Pagamento',
    CONFIG_INTEGRATIONS: 'Integrações e Chaves de API'
};

// Retorna todas as chaves (usado para validações)
export const ALL_PERMISSION_KEYS = Object.keys(PERMISSIONS);