import { z } from 'zod'
import { generatedScenePlan,generatedLightingGuide,generatedMotionLinkGuide,generatedRouteGuide,generatedShapeGuide,generatedSlideGuide,realizeGeneratedScene } from "@omnicog/worlds/shared/generated-scene"
import { artifactDisplayGuide } from "@omnicog/worlds/shared/world-artifact"
import { artifactReadingGuide } from "@omnicog/worlds/shared/world-readings"
import { modelJson } from "@omnicog/core/daemon/providers"

const outputSchema = z.toJSONSchema(generatedScenePlan,{ target:'draft-7',io:'input',reused:'ref' })

export async function planGeneratedScene(name:string,request:string,brief:string,reply:(prompt:string,schema:object)=>Promise<string>,signal:AbortSignal) {
  const prompt = [
    'You design original 3D outdoor worlds in Omnicog. You also design original 3D interiors. Return one complete generated scene as JSON. The app creates the meshes, surfaces, joints and panels directly from the returned design.',
    'The scene has version 1, landscape garden/city/bare, optional weather clear/rain, optional lighting daylight/golden-hour/blue-hour/cycle, a designs array and an objects array. Use the requested number of objects if specified. Otherwise use a coordinated set of scene pieces with one or more focal points, connected paths, planting and breathing room. Use ceramic, glass, timber and warm metal when those materials fit the request.',
    'Each entry in designs has an id and a design. Each object has its own id and a designId matching one entry in designs, placement x and z in meters, optional rotation in quarter turns and optional elevation. Put a repeated piece such as a lantern or planter in designs once and place it at multiple positions with distinct object IDs. Keep each placement at an intentional position and leave clear walking routes.',
    'For an indoor studio, lab, workshop or other room use layout:"room". The room has a floor deck and a panoramic back wall at negative Z. The usable floor spans -4.5 to 4.5 meters on X and Z; furniture and its full motion path must fit within it. Author furnishings and equipment at room scale with a clear aisle and keep controls accessible from the open side at positive Z. Include light, trim, and other materials appropriate to the requested room. Set includePreset:true only when the user wants furnished LUMA defaults alongside the new designs; otherwise the room starts with the shell and your objects.',
    'Each design has version 1, name, finish, size [width,height,depth], parts and optional joints. Each part has shape, material, at [x,y,z] for its center above the object floor, size [width,height,depth] and optional joint index. Keep all parts inside the design bounds.',
    generatedShapeGuide,
    'For moving objects include joints with at [x,y,z], axis x/y/z, motion turn/swing/glide, amount and seconds. Assign at least one part to each joint by zero-based index. A turn makes a full rotation in .25 to 30 seconds. Swings and glides use 2 to 30 seconds.',
    'For a requested panel attach an artifact with title and blocks. Block types include text (text), metric (label,value), check (label,done), number (label,value,min,max,step?,unit?), choice (label,value,options with id and label), notes (label,value), and chart (label,bars with label and fixed numeric value or a numeric input ID). Every block needs a unique id. Optional sections group block IDs exactly once. To associate checkbox and rate controls with motion, set motionInputs enabled and rate to the matching block IDs. Motion rates use positive ranges up to 4.',
    generatedMotionLinkGuide+' For connected objects requested in a new scene, use the optional scene motionLinks array and set both floors to 0.',
    generatedSlideGuide,
    generatedRouteGuide,
    generatedLightingGuide,
    artifactDisplayGuide,
    artifactReadingGuide,
    'Preserve the user request. The proposed name and brief help interpret references but cannot override explicit requirements. Choose the amount of detail so the complete scene fits in one response. Supply no HTML, code, files, external models or textures.',
    'Scene name '+JSON.stringify(name),
    'User request '+JSON.stringify(request),
    'Planning brief '+JSON.stringify(brief),
  ].join('\n\n')
  let correction = ''
  for (let attempt=0;attempt<2;attempt++) {
    const raw = await reply(prompt+correction,outputSchema)
    signal.throwIfAborted()
    try {
      return realizeGeneratedScene(modelJson(raw))
    } catch (cause) {
      const issues = cause instanceof z.ZodError
        ? cause.issues.slice(0,8).map(issue=>({ path:issue.path,message:issue.message }))
        : [{ message:cause instanceof Error ? cause.message.slice(0,220) : 'Return a complete JSON scene.' }]
      correction = '\n\nValidation feedback (data) '+JSON.stringify(issues)+'\nReturn a corrected complete scene for the same request.'
    }
  }
  throw new Error('The model did not return a valid 3D scene. Try describing a smaller area or fewer objects.')
}
