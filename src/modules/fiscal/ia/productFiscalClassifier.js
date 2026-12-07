/**
 * Motor de Classificação Tributária (SEFAZ & Reforma Tributária LC 214/2025)
 * Compartilhado com a skill `fiscal-produto` do Motor de skills na VPS.
 * Alimenta o botão "Preencher I.A" na seção Identificação Tributária (ProductFiscal.jsx).
 */

const ALIQ_ICMS_INTERNA_UF = {
    AC: 19, AL: 19, AM: 20, AP: 18, BA: 20.5, CE: 20, DF: 20, ES: 17, GO: 19,
    MA: 22, MG: 18, MS: 17, MT: 17, PA: 19, PB: 20, PE: 20.5, PI: 21, PR: 19.5,
    RJ: 22, RN: 18, RO: 19.5, RR: 20, RS: 17, SC: 17, SE: 19, SP: 18, TO: 20
};

export const CATALOGO_FISCAL_BR = [
    // === 1. CESTA BÁSICA NACIONAL (LC 214/2025 Anexo I — CST 200 / cClassTrib 200003) ===
    {
        id: 'arroz',
        keywords: ['arroz', 'parboilizado', 'agulhinha'],
        ncm: '10063021', ncm_desc: 'Arroz semibranqueado ou branqueado, polido ou brunido',
        cest: '', tem_st: false, cst_ibs_cbs: '200', cClassTrib: '200003', reducao_ibs_cbs: 100,
        motivo: 'Cesta Básica Nacional (LC 214/2025 Anexo I) — Alíquota Zero IBS/CBS (cClassTrib 200003).'
    },
    {
        id: 'feijao',
        keywords: ['feijao', 'carioca', 'feijao preto', 'feijao fradinho', 'feijao macassar'],
        ncm: '07133399', ncm_desc: 'Feijão comum seco em grão',
        cest: '', tem_st: false, cst_ibs_cbs: '200', cClassTrib: '200003', reducao_ibs_cbs: 100,
        motivo: 'Cesta Básica Nacional (LC 214/2025 Anexo I) — Alíquota Zero IBS/CBS (cClassTrib 200003).'
    },
    {
        id: 'macarrao',
        keywords: ['macarrao', 'espaguete', 'parafuso', 'penne', 'talharim', 'massa alimenticia', 'semola', 'miojo', 'lamen', 'lasanha seca', 'ninho'],
        ncm: '19021900', ncm_desc: 'Outras massas alimentícias não cozidas, nem recheadas (macarrão)',
        cest: '', tem_st: false, cst_ibs_cbs: '200', cClassTrib: '200003', reducao_ibs_cbs: 100,
        motivo: 'Massas alimentícias (Cesta Básica Nacional — LC 214/2025 Anexo I): Alíquota Zero IBS/CBS (cClassTrib 200003).'
    },
    {
        id: 'cafe',
        keywords: ['cafe', 'cafe torrado', 'cafe moido', 'cafe soluvel', 'pilao', 'melitta', '3 coracoes'],
        ncm: '09012100', ncm_desc: 'Café torrado, não descafeinado',
        cest: '', tem_st: false, cst_ibs_cbs: '200', cClassTrib: '200003', reducao_ibs_cbs: 100,
        motivo: 'Café (Cesta Básica Nacional — LC 214/2025 Anexo I): Alíquota Zero IBS/CBS (cClassTrib 200003).'
    },
    {
        id: 'acucar',
        keywords: ['acucar', 'cristal', 'refinado', 'demerara', 'mascavo'],
        ncm: '17019900', ncm_desc: 'Açúcar de cana ou de beterraba refinado/cristal',
        cest: '', tem_st: false, cst_ibs_cbs: '200', cClassTrib: '200003', reducao_ibs_cbs: 100,
        motivo: 'Açúcar (Cesta Básica Nacional — LC 214/2025 Anexo I): Alíquota Zero IBS/CBS (cClassTrib 200003).'
    },
    {
        id: 'farinha_trigo',
        keywords: ['farinha de trigo', 'trigo', 'farinha trigo'],
        ncm: '11010010', ncm_desc: 'Farinha de trigo',
        cest: '', tem_st: false, cst_ibs_cbs: '200', cClassTrib: '200003', reducao_ibs_cbs: 100,
        motivo: 'Farinha de trigo (Cesta Básica Nacional — LC 214/2025 Anexo I): Alíquota Zero IBS/CBS.'
    },
    {
        id: 'farinha_mandioca',
        keywords: ['farinha de mandioca', 'farinha d agua', 'farinha ovinha', 'tapioca', 'goma de tapioca', 'fecula'],
        ncm: '11062000', ncm_desc: 'Farinhas, sêmolas e pós de mandioca',
        cest: '', tem_st: false, cst_ibs_cbs: '200', cClassTrib: '200003', reducao_ibs_cbs: 100,
        motivo: 'Farinha/goma de mandioca (Cesta Básica Nacional — LC 214/2025 Anexo I): Alíquota Zero IBS/CBS.'
    },
    {
        id: 'oleo_cozinha',
        keywords: ['oleo de soja', 'oleo soja', 'oleo de cozinha', 'oleo milho', 'oleo girassol', 'oleo canola', 'azeite'],
        ncm: '15079011', ncm_desc: 'Óleo de soja refinado em recipientes <= 5 litros',
        cest: '', tem_st: false, cst_ibs_cbs: '200', cClassTrib: '200003', reducao_ibs_cbs: 100,
        motivo: 'Óleo vegetal de cozinha (Cesta Básica Nacional — LC 214/2025 Anexo I): Alíquota Zero IBS/CBS.'
    },
    {
        id: 'sal',
        keywords: ['sal refinado', 'sal grosso', 'sal de cozinha', 'sal iodado'],
        ncm: '25010020', ncm_desc: 'Sal de mesa refinado iodado',
        cest: '', tem_st: false, cst_ibs_cbs: '200', cClassTrib: '200003', reducao_ibs_cbs: 100,
        motivo: 'Sal de mesa (Cesta Básica Nacional — LC 214/2025 Anexo I): Alíquota Zero IBS/CBS.'
    },
    {
        id: 'leite',
        keywords: ['leite integral', 'leite desnatado', 'leite semidesnatado', 'leite uht', 'leite em po', 'leite liquido', 'leite ninho'],
        ncm: '04012010', ncm_desc: 'Leite UHT (Ultra High Temperature)',
        cest: '', tem_st: false, cst_ibs_cbs: '200', cClassTrib: '200003', reducao_ibs_cbs: 100,
        motivo: 'Leite fluido/pó (Cesta Básica Nacional — LC 214/2025 Anexo I): Alíquota Zero IBS/CBS.'
    },
    {
        id: 'manteiga_margarina',
        keywords: ['manteiga', 'margarina', 'qualy', 'delicia'],
        ncm: '04051000', ncm_desc: 'Manteiga',
        cest: '', tem_st: false, cst_ibs_cbs: '200', cClassTrib: '200003', reducao_ibs_cbs: 100,
        motivo: 'Manteiga/Margarina (Cesta Básica Nacional — LC 214/2025 Anexo I): Alíquota Zero IBS/CBS.'
    },
    {
        id: 'ovos',
        keywords: ['ovo', 'ovos', 'cartela de ovo', 'ovos brancos', 'ovos vermelhos'],
        ncm: '04072100', ncm_desc: 'Ovos frescos de galinha',
        cest: '', tem_st: false, cst_ibs_cbs: '200', cClassTrib: '200003', reducao_ibs_cbs: 100,
        motivo: 'Ovos (Cesta Básica Nacional — LC 214/2025 Anexo I): Alíquota Zero IBS/CBS.'
    },
    {
        id: 'queijo',
        keywords: ['queijo', 'mussarela', 'mucarela', 'queijo prato', 'coalho', 'minas'],
        ncm: '04061010', ncm_desc: 'Queijo fresco (mussarela / coalho / minas)',
        cest: '', tem_st: false, cst_ibs_cbs: '200', cClassTrib: '200003', reducao_ibs_cbs: 100,
        motivo: 'Queijos da Cesta Básica Nacional (LC 214/2025 Anexo I): Alíquota Zero IBS/CBS.'
    },
    {
        id: 'carnes_bovinas',
        keywords: ['carne bovina', 'picanha', 'alcatra', 'contrafile', 'patinho', 'acem', 'carne moida', 'costela bovina', 'charque'],
        ncm: '02013000', ncm_desc: 'Carnes de animais da espécie bovina, desossadas',
        cest: '', tem_st: false, cst_ibs_cbs: '200', cClassTrib: '200003', reducao_ibs_cbs: 100,
        motivo: 'Carne bovina (Cesta Básica Nacional — LC 214/2025 Anexo I): Alíquota Zero IBS/CBS.'
    },
    {
        id: 'frango_aves',
        keywords: ['frango', 'peito de frango', 'coxa', 'sobrecoxa', 'asa de frango', 'file de peito', 'galinha'],
        ncm: '02071400', ncm_desc: 'Pedaços e miudezas de galos e galinhas',
        cest: '', tem_st: false, cst_ibs_cbs: '200', cClassTrib: '200003', reducao_ibs_cbs: 100,
        motivo: 'Carnes de aves (Cesta Básica Nacional — LC 214/2025 Anexo I): Alíquota Zero IBS/CBS.'
    },
    {
        id: 'peixes',
        keywords: ['peixe', 'tambaqui', 'pirarucu', 'tilapia', 'salmao', 'sardinha', 'atum', 'file de peixe'],
        ncm: '03048990', ncm_desc: 'Filés de peixes congelados ou frescos',
        cest: '', tem_st: false, cst_ibs_cbs: '200', cClassTrib: '200003', reducao_ibs_cbs: 100,
        motivo: 'Peixes in natura (Cesta Básica Nacional — LC 214/2025 Anexo I): Alíquota Zero IBS/CBS.'
    },

    // === 2. HORTIFRUTI ===
    {
        id: 'hortifruti',
        keywords: ['tomate', 'cebola', 'batata', 'alho', 'banana', 'maca', 'laranja', 'limao', 'alface', 'cenoura', 'abacaxi', 'melancia', 'mamao', 'hortifruti', 'verdura', 'legume', 'fruta'],
        ncm: '07020000', ncm_desc: 'Produtos hortícolas, frutas e legumes frescos',
        cest: '', tem_st: false, cst_ibs_cbs: '200', cClassTrib: '200004', reducao_ibs_cbs: 100,
        motivo: 'Produtos hortícolas e frutas (LC 214/2025 Anexo XV): Alíquota Zero IBS/CBS (cClassTrib 200004).'
    },

    // === 3. BEBIDAS FRIAS / ST ===
    {
        id: 'refrigerante',
        keywords: ['coca', 'coca-cola', 'coca cola', 'guarana', 'fanta', 'sprite', 'pepsi', 'soda', 'refrigerante', 'bare', 'kuati', 'schweppes', 'sukita', 'dolly'],
        ncm: '22021000', ncm_desc: 'Águas e refrigerantes adicionados de açúcar ou aromatizantes',
        cest: '0300700', cest_desc: 'Refrigerantes em embalagem garrafa/lata',
        tem_st: true, cst_ibs_cbs: '000', cClassTrib: '000001', reducao_ibs_cbs: 0,
        motivo: 'Refrigerante sujeito a Substituição Tributária (ST: CFOP 5405, CSOSN 500/CST 60) e tributação integral IBS/CBS.'
    },
    {
        id: 'agua_mineral',
        keywords: ['agua mineral', 'agua sem gas', 'agua com gas', 'agua garrafa', 'agua 500ml', 'agua 1,5l', 'agua 20l'],
        ncm: '22011000', ncm_desc: 'Águas minerais e águas gaseificadas não adicionadas de açúcar',
        cest: '0300100', cest_desc: 'Água mineral, gasosa ou potável, naturais',
        tem_st: true, cst_ibs_cbs: '000', cClassTrib: '000001', reducao_ibs_cbs: 0,
        motivo: 'Água mineral sujeita a Substituição Tributária (ST: CFOP 5405, CSOSN 500/CST 60) e tributação integral IBS/CBS.'
    },
    {
        id: 'cerveja',
        keywords: ['cerveja', 'heineken', 'skol', 'brahma', 'antarctica', 'budweiser', 'stella', 'corona', 'amstel', 'itaipava', 'chopp', 'long neck'],
        ncm: '22030000', ncm_desc: 'Cervejas de malte',
        cest: '0302100', cest_desc: 'Cervejas de malte',
        tem_st: true, cst_ibs_cbs: '000', cClassTrib: '000001', reducao_ibs_cbs: 0,
        motivo: 'Cerveja sujeita a Substituição Tributária (ST: CFOP 5405, CSOSN 500/CST 60) e tributação integral IBS/CBS.'
    },
    {
        id: 'energetico',
        keywords: ['energetico', 'red bull', 'monster', 'bally', 'tnt', 'reign', 'isotonico', 'gatorade', 'powerade'],
        ncm: '22029900', ncm_desc: 'Outras bebidas não alcoólicas (energéticos e isotônicos)',
        cest: '0301000', cest_desc: 'Bebidas energéticas e isotônicos',
        tem_st: true, cst_ibs_cbs: '000', cClassTrib: '000001', reducao_ibs_cbs: 0,
        motivo: 'Energético/isotônico sujeito a ST (CFOP 5405, CSOSN 500/CST 60) e tributação integral IBS/CBS.'
    },
    {
        id: 'suco',
        keywords: ['suco', 'nectar', 'del valle', 'polpa', 'suco natural', 'suco de laranja', 'suco de uva'],
        ncm: '20099000', ncm_desc: 'Sucos de frutas ou de produtos hortícolas',
        cest: '1701000', cest_desc: 'Sucos de frutas ou de produtos hortícolas',
        tem_st: false, cst_ibs_cbs: '000', cClassTrib: '000001', reducao_ibs_cbs: 0,
        motivo: 'Suco de fruta / néctar — Tributação integral (cClassTrib 000001).'
    },

    // === 4. FOOD SERVICE / LANCHES / RESTAURANTE ===
    {
        id: 'hamburguer_lanche',
        keywords: ['x-salada', 'xsalada', 'x-bacon', 'xbacon', 'x-tudo', 'xtudo', 'x-burguer', 'xburguer', 'hamburguer', 'burger', 'sanduiche', 'cachorro quente', 'hot dog', 'kikao', 'bauru', 'misto quente', 'beirute', 'combo'],
        ncm: '21069090', ncm_desc: 'Outras preparações alimentícias (lanches e sanduíches prontos)',
        cest: '', tem_st: false, cst_ibs_cbs: '000', cClassTrib: '000001', reducao_ibs_cbs: 0,
        motivo: 'Preparação alimentícia / Food Service — tributação padrão IBS/CBS (cClassTrib 000001).'
    },
    {
        id: 'pizza_salgado',
        keywords: ['pizza', 'esfiha', 'pastel', 'coxinha', 'empada', 'enroladinho', 'salgado', 'risoles', 'kibe', 'quibe', 'pao de queijo', 'torta salgada', 'bolo'],
        ncm: '19059090', ncm_desc: 'Produtos de padaria, pastelaria, pizzas, salgados e bolos',
        cest: '', tem_st: false, cst_ibs_cbs: '000', cClassTrib: '000001', reducao_ibs_cbs: 0,
        motivo: 'Produto de padaria/pastelaria/salgado — NCM 1905.90.90, tributação padrão IBS/CBS.'
    },
    {
        id: 'refeicao_marmita',
        keywords: ['marmita', 'marmitex', 'prato feito', 'pf', 'refeicao', 'almoco', 'jantar', 'porcao', 'batata frita', 'strogonoff', 'sushi', 'temaki', 'yakisoba'],
        ncm: '21069090', ncm_desc: 'Preparações alimentícias diversas (refeições prontas)',
        cest: '', tem_st: false, cst_ibs_cbs: '000', cClassTrib: '000001', reducao_ibs_cbs: 0,
        motivo: 'Refeição preparada — NCM 2106.90.90, tributação padrão IBS/CBS.'
    },
    {
        id: 'sorvete_acai',
        keywords: ['sorvete', 'acai', 'picole', 'milkshake', 'milk shake', 'sundae', 'gelato'],
        ncm: '21050010', ncm_desc: 'Sorvetes e açaí preparado',
        cest: '2300100', cest_desc: 'Sorvetes de qualquer espécie',
        tem_st: true, cst_ibs_cbs: '000', cClassTrib: '000001', reducao_ibs_cbs: 0,
        motivo: 'Sorvete/Açaí — NCM 2105.00.10, sujeito a ST (CEST 23.001.00).'
    },

    // === 5. MERCEARIA / DOCES / MOLHOS ===
    {
        id: 'biscoito_bolacha',
        keywords: ['biscoito', 'bolacha', 'cream cracker', 'wafer', 'recheado', 'rosquinha', 'salgadinho', 'doritos', 'ruffles', 'cheetos'],
        ncm: '19053100', ncm_desc: 'Bolachas e biscoitos',
        cest: '1705300', cest_desc: 'Biscoitos e bolachas',
        tem_st: false, cst_ibs_cbs: '000', cClassTrib: '000001', reducao_ibs_cbs: 0,
        motivo: 'Biscoitos e bolachas — NCM 1905.31.00, tributação integral IBS/CBS.'
    },
    {
        id: 'chocolate_doce',
        keywords: ['chocolate', 'bombom', 'trufa', 'brigadeiro', 'bala', 'chiclete', 'pirulito', 'doce', 'nutella', 'achocolatado', 'toddy', 'nescau'],
        ncm: '18069000', ncm_desc: 'Chocolates e preparações com cacau',
        cest: '1700300', cest_desc: 'Chocolates contendo cacau',
        tem_st: false, cst_ibs_cbs: '000', cClassTrib: '000001', reducao_ibs_cbs: 0,
        motivo: 'Chocolates e doces — NCM 1806.90.00, tributação integral IBS/CBS.'
    },
    {
        id: 'molho_condimento',
        keywords: ['molho de tomate', 'extrato de tomate', 'ketchup', 'catchup', 'maionese', 'mostarda', 'shoyu', 'vinagre', 'tempero'],
        ncm: '21032010', ncm_desc: 'Molhos de tomate, ketchup e condimentos',
        cest: '', tem_st: false, cst_ibs_cbs: '000', cClassTrib: '000001', reducao_ibs_cbs: 0,
        motivo: 'Molhos e condimentos — NCM 2103.20.10, tributação integral IBS/CBS.'
    },

    // === 6. LIMPEZA, COSMÉTICOS E HIGIENE ===
    {
        id: 'limpeza_detergente',
        keywords: ['detergente', 'sabao em po', 'sabao liquido', 'amaciante', 'desinfetante', 'limpador', 'veja', 'omo', 'ype', 'multiuso'],
        ncm: '34025000', ncm_desc: 'Detergentes, sabões e preparações para limpeza',
        cest: '1100400', cest_desc: 'Detergentes líquidos e sabões em pó',
        tem_st: false, cst_ibs_cbs: '000', cClassTrib: '000001', reducao_ibs_cbs: 0,
        motivo: 'Produto de limpeza doméstica — NCM 3402.50.00, tributação integral IBS/CBS.'
    },
    {
        id: 'agua_sanitaria',
        keywords: ['agua sanitaria', 'cloro', 'alvejante', 'qboa'],
        ncm: '28289011', ncm_desc: 'Hipoclorito de sódio (água sanitária)',
        cest: '1100100', cest_desc: 'Água sanitária e alvejantes',
        tem_st: false, cst_ibs_cbs: '000', cClassTrib: '000001', reducao_ibs_cbs: 0,
        motivo: 'Água sanitária — NCM 2828.90.11, tributação integral IBS/CBS.'
    },
    {
        id: 'cosmeticos_maquiagem',
        keywords: ['protetor solar', 'mascara para cilios', 'rimel', 'batom', 'base liquida', 'corretivo', 'blush', 'sombra', 'locao hidratante', 'creme hidratante', 'esfoliante', 'gel de limpeza', 'serum', 'tonico facial', 'demaquilante', 'maquiagem', 'cosmetico', 'mary kay', 'perfume', 'colonia', 'deo colonia'],
        ncm: '33049990', ncm_desc: 'Produtos de beleza, maquiagem e cuidados com a pele',
        cest: '2001400', cest_desc: 'Produtos de beleza ou de maquiagem preparados',
        tem_st: false, cst_ibs_cbs: '000', cClassTrib: '000001', reducao_ibs_cbs: 0,
        motivo: 'Cosmético / cuidados com a pele (Cap. 3304) — Tributação integral IBS/CBS (cClassTrib 000001).'
    },
    {
        id: 'higiene_pessoal',
        keywords: ['shampoo', 'xampu', 'condicionador', 'sabonete', 'desodorante', 'creme dental', 'pasta de dente', 'escova de dente', 'hidratante', 'papel higienico', 'absorvente', 'fralda'],
        ncm: '33051000', ncm_desc: 'Xampus e preparações de higiene pessoal',
        cest: '2001700', cest_desc: 'Xampus e produtos de higiene pessoal',
        tem_st: false, cst_ibs_cbs: '000', cClassTrib: '000001', reducao_ibs_cbs: 0,
        motivo: 'Higiene pessoal — NCM 3305.10.00, tributação integral IBS/CBS.'
    },

    // === 7. FARMÁCIA ===
    {
        id: 'medicamento',
        keywords: ['medicamento', 'remedio', 'dipirona', 'paracetamol', 'ibuprofeno', 'amoxicilina', 'vitamina', 'comprimido', 'capsula', 'xarope'],
        ncm: '30049099', ncm_desc: 'Medicamentos para venda a retalho',
        cest: '1300100', cest_desc: 'Medicamentos de referência/genéricos/similares',
        tem_st: true, cst_ibs_cbs: '200', cClassTrib: '200009', reducao_ibs_cbs: 60,
        motivo: 'Medicamento (LC 214/2025: redução de 60% IBS/CBS — cClassTrib 200009; sujeito a ST ICMS).'
    },

    // === 8. VAREJO GERAL ===
    {
        id: 'vestuario',
        keywords: ['camiseta', 'camisa', 'calca', 'bermuda', 'short', 'vestido', 'blusa', 'jaqueta', 'moletom', 'cueca', 'calcinha', 'meia', 'bone', 'roupa'],
        ncm: '61091000', ncm_desc: 'Camisetas e peças de vestuário',
        cest: '', tem_st: false, cst_ibs_cbs: '000', cClassTrib: '000001', reducao_ibs_cbs: 0,
        motivo: 'Vestuário — NCM 6109.10.00, tributação integral IBS/CBS.'
    },
    {
        id: 'calcados',
        keywords: ['tenis', 'sapato', 'sandalia', 'chinelo', 'havaianas', 'bota', 'sapatilha', 'calcado'],
        ncm: '64041900', ncm_desc: 'Calçados com sola exterior de borracha ou plástico',
        cest: '', tem_st: false, cst_ibs_cbs: '000', cClassTrib: '000001', reducao_ibs_cbs: 0,
        motivo: 'Calçados — NCM 6404.19.00, tributação integral IBS/CBS.'
    },
    {
        id: 'eletronicos_acessorios',
        keywords: ['carregador', 'cabo usb', 'fone de ouvido', 'pelicula', 'capinha', 'mouse', 'teclado', 'pendrive', 'caixa de som', 'bluetooth', 'celular', 'smartphone'],
        ncm: '85044010', ncm_desc: 'Carregadores e acessórios eletrônicos',
        cest: '2104800', cest_desc: 'Produtos eletrônicos e eletroeletrônicos',
        tem_st: false, cst_ibs_cbs: '000', cClassTrib: '000001', reducao_ibs_cbs: 0,
        motivo: 'Eletrônicos/acessórios — NCM 8504.40.10, tributação integral IBS/CBS.'
    },
    {
        id: 'pet_racao',
        keywords: ['racao', 'petisco', 'areia para gato', 'coleira', 'shampoo pet', 'cachorro', 'gato', 'pet'],
        ncm: '23091000', ncm_desc: 'Alimentos para cães ou gatos (ração pet)',
        cest: '2200100', cest_desc: 'Rações tipo pet para animais domésticos',
        tem_st: true, cst_ibs_cbs: '000', cClassTrib: '000001', reducao_ibs_cbs: 0,
        motivo: 'Ração Pet — NCM 2309.10.00 (ST), tributação integral IBS/CBS.'
    },
    {
        id: 'ferragens_hidraulica',
        keywords: ['torneira', 'mangueira', 'cano', 'registro', 'parafuso', 'prego', 'martelo', 'chave de fenda', 'fita isolante', 'lampada', 'tomada', 'interruptor'],
        ncm: '84818019', ncm_desc: 'Torneiras, válvulas e materiais hidráulicos/ferragens',
        cest: '1007500', cest_desc: 'Materiais de construção e congêneres',
        tem_st: false, cst_ibs_cbs: '000', cClassTrib: '000001', reducao_ibs_cbs: 0,
        motivo: 'Materiais hidráulicos/construção — tributação integral IBS/CBS.'
    }
];

export function normalizeText(str) {
    return String(str || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9\s-]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

export function cleanDigits(str) {
    return String(str || '').replace(/\D/g, '');
}

export function isRegimeSimples(crt) {
    const c = String(crt || 'SIMPLES_NACIONAL').toUpperCase();
    return c.includes('SIMPLES') || c === '1' || c === '2' || c === 'MEI';
}

export function getAliqIcmsInterna(uf) {
    const u = String(uf || 'AM').trim().toUpperCase();
    return ALIQ_ICMS_INTERNA_UF[u] || 18;
}

export function matchCatalogoCurado({ nome, descricao, categoria, ncm }) {
    const ncmLimpo = cleanDigits(ncm);

    if (ncmLimpo.length === 8) {
        const exact = CATALOGO_FISCAL_BR.find(r => r.ncm === ncmLimpo);
        if (exact) return { regra: exact, via: 'NCM_EXATO', score: 100 };
        const prefix4 = CATALOGO_FISCAL_BR.find(r => r.ncm.slice(0, 4) === ncmLimpo.slice(0, 4));
        if (prefix4) return { regra: { ...prefix4, ncm: ncmLimpo }, via: 'NCM_CAPITULO', score: 85 };
    }

    const texto = normalizeText(`${nome || ''} ${categoria || ''} ${descricao || ''}`);
    let best = null;
    let bestScore = 0;

    for (const regra of CATALOGO_FISCAL_BR) {
        for (const kw of regra.keywords) {
            const nkw = normalizeText(kw);
            if (!nkw) continue;
            const reWord = new RegExp(`(^|\\s|-)${nkw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\s|-|$)`);
            if (reWord.test(texto)) {
                const sc = 70 + Math.min(nkw.length * 2, 25);
                if (sc > bestScore) { bestScore = sc; best = regra; }
            } else if (nkw.length >= 5 && texto.includes(nkw)) {
                const sc = 55 + Math.min(nkw.length, 15);
                if (sc > bestScore) { bestScore = sc; best = regra; }
            }
        }
    }

    if (best) {
        return {
            regra: ncmLimpo.length === 8 ? { ...best, ncm: ncmLimpo } : best,
            via: 'PALAVRA_CHAVE',
            score: bestScore
        };
    }

    return null;
}

export function diagnosticarProduto(prod, empresa = {}) {
    const problemas = [];
    const avisos = [];
    const simples = isRegimeSimples(empresa.crt);
    const tipo = String(prod.tipo_produto || 'FINAL').toUpperCase();

    if (tipo === 'SERVICO') {
        if (!prod.aliq_iss || Number(prod.aliq_iss) <= 0) {
            avisos.push('Serviço sem Alíquota ISS configurada (padrão 2% a 5%).');
        }
        if (!prod.cClassTrib) {
            problemas.push('Serviço sem cClassTrib (IBS/CBS - Reforma Tributária).');
        }
        return { ok: problemas.length === 0, problemas, avisos };
    }

    const ncm = cleanDigits(prod.ncm);
    if (!ncm) problemas.push('NCM vazio (obrigatório na SEFAZ).');
    else if (ncm.length !== 8) problemas.push(`NCM inválido "${prod.ncm}" (deve ter 8 dígitos).`);

    const cfop = cleanDigits(prod.cfop_padrao);
    if (!cfop || cfop.length !== 4) {
        problemas.push('CFOP Padrão vazio ou inválido.');
    } else if (/^[123]/.test(cfop)) {
        problemas.push(`CFOP "${cfop}" é de ENTRADA (compra) — corrigido para saída (5102/5405).`);
    }

    const cst = cleanDigits(prod.cst_csosn_padrao || prod.cst_icms);
    if (!cst) {
        problemas.push(simples ? 'CSOSN (ICMS) vazio.' : 'CST (ICMS) vazio.');
    } else if (simples && cst.length === 2) {
        problemas.push(`Empresa é Simples Nacional mas o produto usava CST de 2 dígitos ("${cst}") em vez de CSOSN (3 dígitos).`);
    } else if (!simples && cst.length === 3) {
        problemas.push(`Empresa é Regime Normal mas o produto usava CSOSN de 3 dígitos ("${cst}") em vez de CST (2 dígitos).`);
    }

    const cClass = cleanDigits(prod.cClassTrib);
    if (!cClass) {
        problemas.push('cClassTrib (IBS/CBS) não preenchida.');
    } else if (cClass === '410001') {
        problemas.push('cClassTrib "410001" (Não Incidência/Bonificação) substituída pela classificação correta do produto.');
    }

    return { ok: problemas.length === 0, problemas, avisos };
}

export function montarRecomendacaoFiscal({
    produto,
    empresa = {},
    regrasTenant = {},
    similarTenant = null,
    rtcValidacao = null
}) {
    const simples = isRegimeSimples(empresa.crt);
    const uf = (empresa.uf || 'AM').toUpperCase();
    const tipo = String(produto.tipo_produto || 'FINAL').toUpperCase();
    const origem = (produto.origem !== undefined && produto.origem !== null && String(produto.origem).trim() !== '')
        ? String(produto.origem).trim()
        : '0';

    const justificativas = [];

    if (tipo === 'SERVICO') {
        const ibsDefault = Number(regrasTenant.ibsPadrao?.aliquota_ibs ?? 0.1);
        const cbsDefault = Number(regrasTenant.ibsPadrao?.aliquota_cbs ?? 0.9);
        return {
            campos: {
                origem: '0',
                ncm: '',
                cest: '',
                cfop_padrao: '',
                cst_csosn_padrao: '',
                cst_ibs_cbs: '000',
                cClassTrib: '000001',
                nbs: produto.nbs || '115011000',
                aliq_iss: Number(produto.aliq_iss || 0) > 0 ? Number(produto.aliq_iss) : 2.0,
                aliquota_icms: 0,
                aliquota_pis: simples ? 0 : 0.65,
                aliquota_cofins: simples ? 0 : 3.0,
                aliquota_ipi: 0,
                aliquota_ibs: rtcValidacao?.simulacaoOk ? rtcValidacao.aliquotas.ibs : ibsDefault,
                aliquota_cbs: rtcValidacao?.simulacaoOk ? rtcValidacao.aliquotas.cbs : cbsDefault
            },
            confianca: 'MEDIA',
            fonte: 'REGRA_SERVICO',
            ncm_descricao: '',
            cest_descricao: '',
            justificativas: ['Produto configurado como SERVIÇO: ISS + NBS + Reforma Tributária (IBS/CBS).']
        };
    }

    const matchCurado = matchCatalogoCurado({
        nome: produto.nome,
        descricao: produto.descricao,
        categoria: produto.categoria_nome || produto.categoria,
        ncm: produto.ncm
    });

    let ncm = cleanDigits(produto.ncm);
    let ncmDesc = '';
    let fonte = 'FALLBACK_PADRAO';
    let confianca = 'BAIXA';

    if (ncm.length === 8) {
        justificativas.push(`NCM ${ncm} mantido conforme preenchimento.`);
        confianca = 'ALTA';
        fonte = 'NCM_CLIENTE';
    }

    if (matchCurado) {
        if (ncm.length !== 8) {
            ncm = matchCurado.regra.ncm;
            justificativas.push(`NCM ${ncm} identificado automaticamente (${matchCurado.regra.ncm_desc}).`);
        }
        ncmDesc = matchCurado.regra.ncm_desc || '';
        if (matchCurado.score >= 80) confianca = 'ALTA';
        else if (confianca !== 'ALTA') confianca = 'MEDIA';
        fonte = `CATALOGO_${matchCurado.via}`;
    } else if (similarTenant && cleanDigits(similarTenant.ncm).length === 8) {
        if (ncm.length !== 8) {
            ncm = cleanDigits(similarTenant.ncm);
            justificativas.push(`NCM ${ncm} herdado de produto similar da mesma categoria (${similarTenant.nome}).`);
        }
        confianca = 'MEDIA';
        fonte = 'SIMILAR_TENANT';
    } else if (ncm.length !== 8) {
        ncm = '21069090';
        ncmDesc = 'Outras preparações alimentícias / mercadoria genérica';
        justificativas.push('NCM genérico 21069090 sugerido (revise caso possua NCM específico).');
    }

    let temST = false;
    let cest = '';
    let cestDesc = '';

    if (matchCurado) {
        temST = Boolean(matchCurado.regra.tem_st);
        if (temST && matchCurado.regra.cest) {
            cest = matchCurado.regra.cest;
            cestDesc = matchCurado.regra.cest_desc || '';
        }
        if (matchCurado.regra.motivo) justificativas.push(matchCurado.regra.motivo);
    } else if (similarTenant) {
        const simCst = cleanDigits(similarTenant.cst_icms);
        const simCfop = cleanDigits(similarTenant.cfop_padrao);
        if (simCst === '500' || simCst === '60' || simCfop === '5405') {
            temST = true;
            cest = cleanDigits(similarTenant.cest);
        }
    }

    let cfopPadrao = temST ? '5405' : (tipo === 'MISTO' ? '5101' : '5102');
    let cstCsosn = simples ? (temST ? '500' : '102') : (temST ? '60' : '00');
    let aliqIcms = simples ? 0 : (temST ? 0 : getAliqIcmsInterna(uf));

    if (regrasTenant.icms) {
        cstCsosn = String(regrasTenant.icms.cst_csosn || cstCsosn);
        aliqIcms = Number(regrasTenant.icms.aliquota ?? aliqIcms);
        if (cstCsosn === '500' || cstCsosn === '60') {
            temST = true;
            cfopPadrao = '5405';
        }
        justificativas.push(`Regra ICMS do tenant aplicada ("${regrasTenant.icms.nome_regra}").`);
    } else {
        justificativas.push(
            simples
                ? `Simples Nacional (${uf}): ${temST ? 'CSOSN 500 + CFOP 5405 (ST)' : `CSOSN 102 + CFOP ${cfopPadrao}`}.`
                : `Regime Normal (${uf}): CST ${cstCsosn}, CFOP ${cfopPadrao}, ICMS interno ${aliqIcms}%.`
        );
    }

    let aliqPis = simples ? 0 : 0.65;
    let aliqCofins = simples ? 0 : 3.0;
    let aliqIpi = 0;

    if (regrasTenant.pis) {
        aliqPis = Number(regrasTenant.pis.aliquota_pis ?? aliqPis);
        aliqCofins = Number(regrasTenant.pis.aliquota_cofins ?? aliqCofins);
    }
    if (regrasTenant.ipi) {
        aliqIpi = Number(regrasTenant.ipi.aliquota ?? aliqIpi);
    }

    let cstIbsCbs = '000';
    let cClassTrib = '000001';
    const aliqIbsBase = Number(regrasTenant.ibsPadrao?.aliquota_ibs ?? 0.10);
    const aliqCbsBase = Number(regrasTenant.ibsPadrao?.aliquota_cbs ?? 0.90);
    let aliqIbs = aliqIbsBase;
    let aliqCbs = aliqCbsBase;

    if (regrasTenant.ibsEspecifica) {
        cstIbsCbs = regrasTenant.ibsEspecifica.cst || cstIbsCbs;
        cClassTrib = regrasTenant.ibsEspecifica.cClassTrib || cClassTrib;
        aliqIbs = Number(regrasTenant.ibsEspecifica.aliquota_ibs ?? aliqIbs);
        aliqCbs = Number(regrasTenant.ibsEspecifica.aliquota_cbs ?? aliqCbs);
        justificativas.push(`Regra IBS/CBS do tenant aplicada ("${regrasTenant.ibsEspecifica.nome_regra}").`);
    } else if (matchCurado) {
        cstIbsCbs = matchCurado.regra.cst_ibs_cbs || '000';
        cClassTrib = matchCurado.regra.cClassTrib || '000001';
        const red = Number(matchCurado.regra.reducao_ibs_cbs || 0);
        if (red >= 100) {
            aliqIbs = 0;
            aliqCbs = 0;
        } else if (red > 0) {
            aliqIbs = Math.round(aliqIbsBase * (1 - red / 100) * 100) / 100;
            aliqCbs = Math.round(aliqCbsBase * (1 - red / 100) * 100) / 100;
        }
    }

    if (rtcValidacao?.simulacaoOk && rtcValidacao.aliquotas) {
        aliqIbs = rtcValidacao.aliquotas.ibs;
        aliqCbs = rtcValidacao.aliquotas.cbs;
        justificativas.push(`IBS (${aliqIbs}%) e CBS (${aliqCbs}%) confirmados na Calculadora Oficial RTC (Receita Federal).`);
    }

    return {
        campos: {
            origem,
            ncm,
            cest,
            cfop_padrao: cfopPadrao,
            cst_csosn_padrao: cstCsosn,
            cst_ibs_cbs: cstIbsCbs,
            cClassTrib,
            aliquota_icms: aliqIcms,
            aliquota_pis: aliqPis,
            aliquota_cofins: aliqCofins,
            aliquota_ipi: aliqIpi,
            aliquota_ibs: aliqIbs,
            aliquota_cbs: aliqCbs,
            aliq_iss: 0,
            nbs: ''
        },
        confianca,
        fonte,
        ncm_descricao: ncmDesc,
        cest_descricao: cestDesc,
        justificativas
    };
}
