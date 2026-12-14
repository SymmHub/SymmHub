import {
    CliffordAttractor,
    DeJongAttractor, 
    ConradiAttractor, 
    FieldIconsAttractor,
    MandelbrotAttractor,
    TinkerbellAttractor,
    OrbifoldFieldAttractor,
    ObjectFactory
} from './modules.js';

const MYNAME = 'AttractorsFactory';

const attInfo = [
    {name: 'Clifford',  creator: CliffordAttractor},
    {name: 'DeJong',    creator: DeJongAttractor},
    {name: 'Conradi',   creator: ConradiAttractor},
    {name: 'Field Icons', creator: FieldIconsAttractor},
    {name: 'Mandelbrot', creator: MandelbrotAttractor},
    {name: 'Tinkerbell', creator: TinkerbellAttractor},
    {name: 'Orbifold Field', creator: OrbifoldFieldAttractor},
]
    
    
function AttractorsFactory(){    
    return ObjectFactory({infoArray: attInfo, defaultName: 'Clifford'});
}


export {
    AttractorsFactory
}
