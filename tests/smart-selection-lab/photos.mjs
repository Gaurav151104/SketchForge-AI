// Manual polygons and approximate ellipses traced from the source photos
// before running any proposal. No re-centering or best-of-click scoring.
export const photos = [
  ['coffee',600,400,[
    ['espresso',291,152,[204,144,211,126,228,108,259,97,289,95,318,99,344,110,360,126,370,157,362,171,336,187,310,193,275,193,249,187,225,176,210,161]],
    ['spoon bowl',361,279,[380,233,399,259,406,276,401,300,386,317,362,326,341,321,329,306,326,284,335,258,355,246]],
    ['handle',213,265,[219,228,236,228,259,237,265,272,228,308,211,305,196,294,196,275],[232,300,247,256,257,245,259,275]],
    ['rim',286,24,[291,113,118,95],[291,113,106,81]]
  ]],
  ['camera',512,512,[
    ['camera body',287,162,[260,151,281,141,324,140,324,155,318,156,317,179,307,180,302,187,269,183,260,175]],
    ['centre post',292,397,[287,345,298,345,298,474,288,474]],
    ['tripod leg',263,401,[279,331,290,331,247,485,233,485]],
    ['pan handle',254,210,[242,208,276,205,276,209,242,214]]
  ]],
  ['astronaut',512,512,[
    ['mission patch',171,387,[171,386,37,37]],
    ['name patch',300,362,[278,340,326,346,329,364,315,379,282,374]],
    ['visor',401,416,[284,511,281,461,286,424,303,390,330,366,360,355,401,355,438,371,470,401,485,442,486,511]],
    ['zip tape',267,395,[253,337,266,344,274,382,276,511,259,511,258,381]]
  ]],
  ['coins',384,303,[
    ['top left',44,54,[44,54,22,20]],['top right',335,43,[335,44,29,28]],
    ['second left',46,123,[46,125,21,20]],['second right',337,125,[337,125,19,20]],
    ['third left',44,197,[44,198,18,19]],['third right',347,188,[347,187,32,31]],
    ['bottom left',46,261,[46,261,28,27]],['bottom right',358,267,[358,268,23,21]]
  ]]
];

export function truthFor(width,height,rings) {
  const mask=new Uint8Array(width*height);
  for (const ring of rings) {
    for(let i=0;i<mask.length;i++){
      const x=i%width+.5,y=Math.floor(i/width)+.5;
      if(ring.length===4){
        const [cx,cy,a,b]=ring;
        if(((x-cx)/a)**2+((y-cy)/b)**2<=1) mask[i]^=255;
      } else for(let j=0,k=ring.length-2;j<ring.length;k=j,j+=2){
        const a=ring[j+1],b=ring[k+1];
        if((a>y)!==(b>y) && x<ring[j]+(y-a)*(ring[k]-ring[j])/(b-a)) mask[i]^=255;
      }
    }
  }
  return mask;
}
