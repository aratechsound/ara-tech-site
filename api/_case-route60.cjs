'use strict'
// Retired migration helper. All old dispatch paths are permanently inactive.
async function route(){return {mail:true,intake:true,moved:true}}
async function moved(){return true}
module.exports={route,moved}
