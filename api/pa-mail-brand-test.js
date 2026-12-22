'use strict'
module.exports=(_req,res)=>{
 res.setHeader('Cache-Control','private, no-store')
 res.setHeader('Referrer-Policy','no-referrer')
 res.setHeader('X-Content-Type-Options','nosniff')
 return res.status(410).json({ok:false,code:'case_desk_moved'})
}
