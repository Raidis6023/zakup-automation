declare module "web-push" {
 export function sendNotification(subscription:{endpoint:string;keys:{auth:string;p256dh:string}},payload:string,options:{timeout:number;TTL:number;vapidDetails:{subject:string;privateKey:string;publicKey:string}}):Promise<unknown>;
}
