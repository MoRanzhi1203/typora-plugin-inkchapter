import { EventEmitter } from 'events'
import { beforeEach,describe,expect,it,vi } from 'vitest'
import { fetchAuthorizedImage,publicAddress,webGrant } from './authorized-web-image'

const io = vi.hoisted(()=>({ lookup:vi.fn(),request:vi.fn() }))
vi.mock('dns',()=>({ lookup:io.lookup }))
vi.mock('https',()=>({ request:io.request }))
vi.mock('http',()=>({ request:io.request }))
const site = 'https://assets.example.org', authorize = webGrant(site)

describe('approved web images',()=>{
  beforeEach(()=>{ vi.resetAllMocks() })
  it.each(['','*','https://127.1','https://private.local','https://raw.githubusercontent.com','https://github.com',
    site+'/folder',site+':8080',site+'?token=hidden','https://example@assets.example.org'])('refuses invalid pairing source %s',raw=>{
    expect(()=>webGrant(raw)).toThrow()
  })
  it.each(['http://assets.example.org/x','https://assets.example.org.evil.org/x',site+'/x?signature=hidden',site+'/x#hidden',
    'https://api.github.com/image','https://assets.example.org@host.example.org/','file:///image.jpg'])('refuses before lookup %s',async raw=>{
    await expect(fetchAuthorizedImage(raw,authorize,1024,new AbortController().signal,()=>{})).rejects.toThrow()
    expect(io.lookup).not.toHaveBeenCalled()
  })
  it.each(['127.0.0.1','10.1.1.2','192.168.0.1','169.254.169.254','100.64.0.1','198.18.1.1','203.0.113.55','224.0.0.3','::1'])('denies nonpublic answer %s',ip=>{
    expect(publicAddress(ip)).toBe(false)
  })
  it.each(['public','mixed','redirect','large','declared','mime','cancel','truncated','changed','compressed'])('pins one address and checks the full response: %s',async event=>{
    const controller = new AbortController(), address = '93.184.216.34'
    io.lookup.mockImplementation((_host,_args,reply)=>reply(null,[{ address },...(event==='mixed' ? [{address:'127.0.0.1'}] : [])]))
    const destroy = vi.fn()
    io.request.mockImplementation(()=>{
      const req = Object.assign(new EventEmitter(),{ destroy,end:()=>{
        if (event === 'cancel') controller.abort()
        const res = Object.assign(new EventEmitter(),{ complete:event!=='truncated',statusCode:event==='redirect' ? 302 : 200,
          headers:{ 'content-type':event==='mime' ? 'text/html' : 'image/png','content-length':event==='declared' ? '11' : undefined,
            'content-encoding':event==='compressed' ? 'gzip' : undefined,location:'http://localhost' } })
        req.emit('response',res); res.emit('data',Buffer.alloc(5)); res.emit('data',Buffer.alloc(event==='large' ? 6 : 5)); res.emit('end')
      } })
      return req
    })
    let checks = 0
    const pending = fetchAuthorizedImage(site+'/a.png',authorize,10,controller.signal,()=>{ if (++checks === 2 && event==='changed') throw Error() })
    if (event==='public') expect(await pending).toHaveLength(10)
    else await expect(pending).rejects.toThrow()
    if (event==='mixed' || event==='changed') { expect(io.request).not.toHaveBeenCalled(); return }
    expect(io.lookup).toHaveBeenCalledOnce(); expect(io.request).toHaveBeenCalledOnce()
    expect(io.request.mock.calls[0][0]).toMatchObject({ hostname:address,servername:'assets.example.org',path:'/a.png',agent:false,rejectUnauthorized:true })
    expect(Object.keys(io.request.mock.calls[0][0].headers).sort()).toEqual(['Accept','Accept-Encoding','Host'])
    expect(destroy).toHaveBeenCalledTimes(event==='public' ? 0 : 1)
  })
})
