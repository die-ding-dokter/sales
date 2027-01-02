// Network listener remains loopback. Check port visibility in Codespaces before starting.
export function devOrigin(env=process.env){
 const mode=env.DDD_DEV_PRIVATE_HTTPS;
 if(!mode&&!env.DDD_DEV_HTTPS_ORIGIN&&env.CODESPACES!=='true')
   return {origin:'http://localhost:5173',privateCodespace:false};
 const name=env.CODESPACE_NAME;
 const origin='https://'+name+'-5173.app.github.dev';
 if(mode!=='yes'||env.CODESPACES!=='true'||!name||!/^[-a-z0-9]+$/.test(name)||
    env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN!=='app.github.dev'||env.DDD_DEV_HTTPS_ORIGIN!==origin)
   throw Error('Exact private Codespaces HTTPS configuration required');
 return {origin,privateCodespace:true};
}
