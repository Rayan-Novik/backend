import jwt from 'jsonwebtoken';

const generateToken = (id, id_tenant, sessao_token = null, tipo = null) => {
  // 🔒 SEGURANÇA: inclui explicitamente o tipo de conta ('DONO' | 'STAFF' | 'CLIENTE')
  // para impedir colisão de IDs entre clientes da loja e funcionários/admins.
  const tipoResolvido = tipo || (id === 'DONO' ? 'DONO' : (sessao_token ? 'STAFF' : 'CLIENTE'));
  return jwt.sign({ id, id_tenant, sessao_token, tipo: tipoResolvido }, process.env.JWT_SECRET, {
    expiresIn: '30d', 
  });
};

export default generateToken;