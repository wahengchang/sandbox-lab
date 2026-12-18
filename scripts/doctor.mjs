import { doctor, failure } from './common.mjs'
try {
  console.log(JSON.stringify(doctor()))
} catch (e) {
  failure(e)
}
