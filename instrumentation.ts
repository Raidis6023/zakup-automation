import type { Instrumentation } from "next";
export const onRequestError:Instrumentation.onRequestError=async(error,request,context)=>{
  if(process.env.NEXT_RUNTIME!=="nodejs")return;
  try{const {recordTechnicalError}=await import("./lib/server/system-diagnostics");await recordTechnicalError(context.routePath,request.method,{error:error instanceof Error?error.message:"Unexpected error"},500,"server",error)}catch{}
};
