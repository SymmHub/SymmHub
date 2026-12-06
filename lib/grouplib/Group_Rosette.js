import {
    getParam,
    iPlane,
    EventProcessor,
    Group,
    ParamChoice,
    ParamInt,
    derivedPresentation,
    orderHandle,
} from './modules.js';


const DEBUG = false;
const MYNAME = 'Group_Rosette';

const RosetteGroupNames = [
    '*n',
    'n',
];

//
//  provides generators and FD for Euclidean rosette (finite point) groups *n and n
//
export class Group_Rosette {

    constructor(opt){
        if(!opt)
            opt = {};

        this.mConfig = {
            type: getParam(opt.type, '*n'),
            n:    getParam(opt.n, 5),
        };

        this.setOptions(opt);

        this.mParams = this.makeParams(this.mConfig, this.onParamChanged.bind(this));
    }

    getClassName(){
        return MYNAME;
    }

    setOptions(opt){
        if(opt.onChanged){
            this.onGroupChanged = opt.onChanged;
            this.eventProcessor = new EventProcessor();
            this.eventProcessor.addEventListener('onChanged', this.onGroupChanged);
        }
    }

    //
    // called from UI when any group param was changed
    //
    onParamChanged(){
        if(DEBUG) console.log(this.constructor.name + '.onParamChanged()', 'eventProcessor:', this.eventProcessor);
        if(this.eventProcessor)
            this.eventProcessor.handleEvent({type: 'onChanged', target: this});
    }

    //
    //  the presentation of the group, from its domain
    //
    getPresentation(){
        const { type, n } = this.mConfig;
        const order = Math.max(2, Math.round(n || 2));
        return derivedPresentation(this, {
            name:   type.replace(/n/g, order),
            family: 'rosette',
            key:    [type, order].join(),
        });
    }

    //
    //  return group description
    //
    getGroup(){
        const cfg = this.mConfig;
        return getRosetteGroup(cfg.type, cfg.n);
    }

    //
    //  the handles on the canvas (the Symmetry tool's group handles, GroupHandles.js):
    //  the order n at the origin
    //
    getHandles(){
        const cfg = this.mConfig;
        const order = Math.max(2, Math.round(cfg.n || 2));
        const half = Math.PI / (2 * order);
        return [orderHandle(this, {
            key: 'n', min: 2, max: 60,
            at: () => [0, 0],
            toward: cfg.type === 'n' ? [0.5, 0] : [0.5 * Math.cos(half), 0.5 * Math.sin(half)],
            title: 'n: the order of the n-fold rotation center',
        })];
    }

    makeParams(cfg, onc){
        return {
            type: ParamChoice({obj: cfg, key: 'type', name: 'type', choice: RosetteGroupNames, onChange: onc}),
            n:    ParamInt({obj: cfg, key: 'n', min: 2, max: 60, onChange: onc}),
        };
    }

    //
    //  return copy of this group maker
    //
    getCopy(){
        return new Group_Rosette(Object.assign({}, this.mConfig));
    }

    //
    //  return external params
    //
    getParams(){
        return this.mParams;
    }

} // class Group_Rosette


//
//  Same fundamental domain centered at the origin as centered spherical *nn and nn,
//  purely Euclidean (all walls are lines through the origin).
//
function getRosetteGroup(type, n){
    const order = Math.max(2, Math.round(n || 2));
    const phi = Math.PI / order;
    const sinf = Math.sin(phi);
    const cosf = Math.cos(phi);

    const s0 = iPlane([0, -1, 0, 0]);
    const s2 = iPlane([-sinf, cosf, 0, 0]);
    const s3 = iPlane([-sinf, -cosf, 0, 0]);

    switch(type){
        default:
        case '*n':
            return new Group({ s: [s0, s2] });
        case 'n':
            return new Group({ s: [s3, s2], t: [[s3, s0], [s0, s3]] });
    }
}
